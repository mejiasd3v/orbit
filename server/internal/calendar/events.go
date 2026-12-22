package calendar

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/coollabsio/orbit/server/internal/access"
	"github.com/coollabsio/orbit/server/internal/audit"
	"github.com/coollabsio/orbit/server/internal/httpx"
	"github.com/coollabsio/orbit/server/internal/platform/db"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/jsonx"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
	"github.com/coollabsio/orbit/server/internal/policy"
)

const (
	titleMax       = 200
	locationMax    = 500
	descriptionMax = 10_000
	peopleMax      = 100
	// An event is at most this long, so a range read finds the ones that began before it.
	lengthMaxMs = 366 * dayMs
	// RangeMaxMs is the longest range of one read.
	RangeMaxMs   = 100 * dayMs
	rangeTasks   = 1000
	reminderLow  = -1440
	reminderHigh = 40_320
)

// Person is a member an event is for.
type Person struct {
	UserID id.ID `json:"user_id"`
	// pending, accepted or declined; for an event that repeats, the answer to all of it.
	Response string `json:"response"`
}

// Event is an event, or one occurrence of an event that repeats.
type Event struct {
	ID          id.ID  `json:"id"`
	CalendarID  id.ID  `json:"calendar_id"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Location    string `json:"location"`
	// All day: starts_at and ends_at are UTC midnights of days, and the end day is not included.
	AllDay   bool             `json:"all_day"`
	StartsAt timestamp.Millis `json:"starts_at"`
	EndsAt   timestamp.Millis `json:"ends_at"`
	Timezone string           `json:"timezone"`
	// The time is taken: booking pages do not offer it.
	Busy   bool    `json:"busy"`
	Repeat *Repeat `json:"repeat"`
	// The day (YYYY-MM-DD) that names this occurrence of an event that repeats; null for the event itself.
	Occurrence *string `json:"occurrence"`
	// Minutes before the start; negative: after midnight of an all-day event; null: no reminder.
	ReminderMinutes *int64   `json:"reminder_minutes"`
	People          []Person `json:"people"`
	CreatedBy       id.ID    `json:"created_by"`
	// The caller may change and delete it.
	CanEdit   bool             `json:"can_edit"`
	Version   uint64           `json:"version"`
	CreatedAt timestamp.Millis `json:"created_at"`
	UpdatedAt timestamp.Millis `json:"updated_at"`

	skips map[string]bool
}

func (e *Event) series() *series {
	zone, _ := loadZone(e.Timezone)
	return &series{start: e.StartsAt, end: e.EndsAt, allDay: e.AllDay, zone: zone, repeat: e.Repeat, skips: e.skips}
}

// Task is a task with a deadline, as the calendar shows it.
type Task struct {
	ID         id.ID  `json:"id"`
	ProjectID  id.ID  `json:"project_id"`
	ProjectKey string `json:"project_key"`
	Number     int64  `json:"number"`
	Title      string `json:"title"`
	// The status's category, such as completed.
	StatusCategory string            `json:"status_category"`
	StatusColor    string            `json:"status_color"`
	AssigneeIDs    []id.ID           `json:"assignee_ids"`
	DueStartAt     *timestamp.Millis `json:"due_start_at"`
	DueAt          timestamp.Millis  `json:"due_at"`
}

// Range is what the calendar shows from one time to another.
type Range struct {
	// The occurrences that touch the range, by start.
	Events []Event `json:"events"`
	// The tasks with a deadline in it, of the projects the caller sees; at most 1,000.
	Tasks    []Task    `json:"tasks"`
	Bookings []Booking `json:"bookings"`
}

// Input is the fields of an event to set; nil (or an unset Patch) keeps the value, or the default of a new event.
type Input struct {
	// Default: the personal calendar.
	CalendarID  *id.ID
	Title       *string
	Description *string
	Location    *string
	AllDay      *bool
	StartsAt    *timestamp.Millis
	EndsAt      *timestamp.Millis
	// Default: the member's own zone, else UTC.
	Timezone *string
	// Default: true, or false for an all-day event.
	Busy            *bool
	Repeat          httpx.Patch[Repeat]
	ReminderMinutes httpx.Patch[int64]
	// The members the event is for. The answers of those who stay are kept.
	PeopleIDs *[]id.ID
}

const eventColumns = "e.id, e.calendar_id, e.title, e.description, e.location, e.all_day, e.starts_at, e.ends_at, " +
	"e.timezone, e.busy, e.repeat_every, e.repeat_interval, e.repeat_days, e.repeat_until, e.reminder_minutes, " +
	"e.version, e.created_by, e.created_at, e.updated_at, c.owner_user_id"

// VisibleSQL is the condition that user (an SQL expression) sees event e of calendar c.
func VisibleSQL(user string) string {
	return "(c.owner_user_id IS NULL OR c.owner_user_id = " + user + " OR EXISTS (SELECT 1 FROM calendar_event_people p " +
		"WHERE p.event_id = e.id AND p.user_id = " + user + "))"
}

// NoticeVisibleSQL is the condition that a row of notifications is not about an event, or about one its recipient still
// sees as a member.
var NoticeVisibleSQL = "(notifications.event_id IS NULL OR EXISTS (SELECT 1 FROM calendar_events e " +
	"JOIN calendars c ON c.id = e.calendar_id JOIN workspaces w ON w.id = e.workspace_id AND w.deleted_at IS NULL " +
	"JOIN memberships m ON m.workspace_id = e.workspace_id " +
	"WHERE e.id = notifications.event_id AND m.user_id = notifications.recipient_user_id AND m.role <> 'guest' " +
	"AND " + VisibleSQL("notifications.recipient_user_id") + "))"

func scanEvent(row interface{ Scan(...any) error }, viewer id.ID) (Event, error) {
	e := Event{People: []Person{}, skips: map[string]bool{}}
	var allDay, busy int64
	var every, until *string
	var interval int64
	var days string
	var owner *id.ID
	if err := row.Scan(&e.ID, &e.CalendarID, &e.Title, &e.Description, &e.Location, &allDay, &e.StartsAt, &e.EndsAt,
		&e.Timezone, &busy, &every, &interval, &days, &until, &e.ReminderMinutes, &e.Version, &e.CreatedBy, &e.CreatedAt,
		&e.UpdatedAt, &owner); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return e, ErrNotFound
		}
		return e, err
	}
	e.AllDay, e.Busy = allDay != 0, busy != 0
	e.CanEdit = owner == nil || *owner == viewer
	if every != nil {
		e.Repeat = &Repeat{Every: *every, Interval: interval, Days: []int{}, Until: until}
		if err := json.Unmarshal([]byte(days), &e.Repeat.Days); err != nil {
			return e, err
		}
	}
	return e, nil
}

// loadEvents reads the events of a query with their people and left-out days.
func loadEvents(ctx context.Context, q db.Querier, viewer id.ID, query string, args ...any) ([]Event, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	events, index := []Event{}, map[id.ID]int{}
	for rows.Next() {
		event, err := scanEvent(rows, viewer)
		if err != nil {
			rows.Close()
			return nil, err
		}
		index[event.ID] = len(events)
		events = append(events, event)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for chunk := range slices.Chunk(events, 200) {
		for _, part := range []struct {
			sql  string
			scan func(rows *sql.Rows) error
		}{
			{"SELECT event_id, user_id, response FROM calendar_event_people WHERE event_id IN (", func(rows *sql.Rows) error {
				var eventID id.ID
				var person Person
				if err := rows.Scan(&eventID, &person.UserID, &person.Response); err != nil {
					return err
				}
				event := &events[index[eventID]]
				event.People = append(event.People, person)
				return nil
			}},
			{"SELECT event_id, day, '' FROM calendar_event_skips WHERE event_id IN (", func(rows *sql.Rows) error {
				var eventID id.ID
				var day, none string
				if err := rows.Scan(&eventID, &day, &none); err != nil {
					return err
				}
				events[index[eventID]].skips[day] = true
				return nil
			}},
		} {
			builder := db.NewSqlBuilder(part.sql)
			list := builder.Separated(", ")
			for _, event := range chunk {
				list.PushBind(event.ID)
			}
			builder.Push(") ORDER BY 1, 2")
			rows, err := q.QueryContext(ctx, builder.SQL(), builder.Args()...)
			if err != nil {
				return nil, err
			}
			for rows.Next() {
				if err := part.scan(rows); err != nil {
					rows.Close()
					return nil, err
				}
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return nil, err
			}
		}
	}
	return events, nil
}

const eventFrom = " FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id "

func event(ctx context.Context, q db.Querier, workspaceID, eventID, viewer id.ID) (Event, error) {
	events, err := loadEvents(ctx, q, viewer, "SELECT "+eventColumns+eventFrom+"WHERE e.id = $1 AND e.workspace_id = $2 AND "+
		VisibleSQL("$3"), eventID, workspaceID, viewer)
	if err != nil {
		return Event{}, err
	}
	if len(events) == 0 {
		return Event{}, ErrNotFound
	}
	return events[0], nil
}

// Event is an event as stored: the first occurrence when it repeats.
func (s *Store) Event(ctx context.Context, workspaceID, actorID, eventID id.ID) (Event, error) {
	if _, err := access.Require(ctx, s.db.Pool(), workspaceID, actorID); err != nil {
		return Event{}, accessError(err)
	}
	return event(ctx, s.db.Pool(), workspaceID, eventID, actorID)
}

// occurrences is the occurrences of events that touch [from, to), by start.
func occurrences(events []Event, from, to timestamp.Millis) []Event {
	found := []Event{}
	for _, event := range events {
		times := event.series()
		for _, start := range times.between(from, to) {
			one := event
			one.StartsAt, one.EndsAt = start, start+event.EndsAt-event.StartsAt
			if event.Repeat != nil {
				day := times.day(start)
				one.Occurrence = &day
			}
			found = append(found, one)
		}
	}
	slices.SortStableFunc(found, func(a, b Event) int { return int(a.StartsAt - b.StartsAt) })
	return found
}

// Events is the occurrences the caller sees that touch [from, to).
func (s *Store) Events(ctx context.Context, workspaceID, actorID id.ID, from, to timestamp.Millis) ([]Event, error) {
	if to <= from || to-from > RangeMaxMs {
		return nil, invalid("to")
	}
	if _, err := access.Require(ctx, s.db.Pool(), workspaceID, actorID); err != nil {
		return nil, accessError(err)
	}
	events, err := loadEvents(ctx, s.db.Pool(), actorID, "SELECT "+eventColumns+eventFrom+"WHERE e.workspace_id = $1 "+
		"AND e.starts_at < $2 AND (e.last_ends_at IS NULL OR e.last_ends_at > $3) AND "+VisibleSQL("$4")+
		" ORDER BY e.starts_at, e.id", workspaceID, to, from, actorID)
	if err != nil {
		return nil, err
	}
	return occurrences(events, from, to), nil
}

// Range is everything the calendar shows in [from, to): events, tasks with a deadline and the caller's bookings.
func (s *Store) Range(ctx context.Context, workspaceID, actorID id.ID, from, to timestamp.Millis) (Range, error) {
	events, err := s.Events(ctx, workspaceID, actorID, from, to)
	if err != nil {
		return Range{}, err
	}
	actor, err := access.Require(ctx, s.db.Pool(), workspaceID, actorID)
	if err != nil {
		return Range{}, accessError(err)
	}
	tasks, err := dueTasks(ctx, s.db.Pool(), workspaceID, actor, from, to)
	if err != nil {
		return Range{}, err
	}
	bookings, err := bookingsIn(ctx, s.db.Pool(), workspaceID, actorID, from, to)
	return Range{Events: events, Tasks: tasks, Bookings: bookings}, err
}

func dueTasks(ctx context.Context, q db.Querier, workspaceID id.ID, actor *policy.Actor, from, to timestamp.Millis) (
	[]Task, error) {
	builder := db.NewSqlBuilder("SELECT t.id, t.project_id, p.project_key, t.number, t.title, s.category, s.color, t.due_start_at, " +
		"t.due_at FROM tasks t JOIN projects p ON p.id = t.project_id JOIN task_statuses s ON s.id = t.status_id " +
		"WHERE t.workspace_id = ")
	builder.PushBind(workspaceID).Push(" AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND t.due_at >= ").PushBind(from).
		Push(" AND COALESCE(t.due_start_at, t.due_at) < ").PushBind(to).
		Push(" AND ").Push(access.ScopeOf(actor).Project("t.project_id")).
		Push(" ORDER BY t.due_at, t.id LIMIT ").PushBind(int64(rangeTasks))
	rows, err := q.QueryContext(ctx, builder.SQL(), builder.Args()...)
	if err != nil {
		return nil, err
	}
	tasks, index := []Task{}, map[id.ID]int{}
	for rows.Next() {
		task := Task{AssigneeIDs: []id.ID{}}
		if err := rows.Scan(&task.ID, &task.ProjectID, &task.ProjectKey, &task.Number, &task.Title, &task.StatusCategory,
			&task.StatusColor, &task.DueStartAt, &task.DueAt); err != nil {
			rows.Close()
			return nil, err
		}
		index[task.ID] = len(tasks)
		tasks = append(tasks, task)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for chunk := range slices.Chunk(tasks, 200) {
		builder := db.NewSqlBuilder("SELECT task_id, user_id FROM task_assignees WHERE task_id IN (")
		list := builder.Separated(", ")
		for _, task := range chunk {
			list.PushBind(task.ID)
		}
		builder.Push(") ORDER BY task_id, user_id")
		rows, err := q.QueryContext(ctx, builder.SQL(), builder.Args()...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var taskID, userID id.ID
			if err := rows.Scan(&taskID, &userID); err != nil {
				rows.Close()
				return nil, err
			}
			tasks[index[taskID]].AssigneeIDs = append(tasks[index[taskID]].AssigneeIDs, userID)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return tasks, nil
}

// ---- Writes ----

// apply sets the fields of input on the event and checks the result.
func (e *Event) apply(input Input) error {
	for _, text := range []struct {
		value     *string
		target    *string
		field     string
		most      int
		multiline bool
	}{{input.Title, &e.Title, "title", titleMax, false}, {input.Location, &e.Location, "location", locationMax, false},
		{input.Description, &e.Description, "description", descriptionMax, true}} {
		if text.value == nil {
			continue
		}
		if *text.target = plain(*text.value, text.multiline); utf8.RuneCountInString(*text.target) > text.most {
			return invalid(text.field)
		}
	}
	if e.Title == "" {
		return invalid("title")
	}
	if input.Timezone != nil {
		e.Timezone = *input.Timezone
	}
	if _, ok := loadZone(e.Timezone); !ok {
		return invalid("timezone")
	}
	if input.AllDay != nil {
		e.AllDay = *input.AllDay
	}
	if input.Busy != nil {
		e.Busy = *input.Busy
	}
	if input.StartsAt != nil {
		// A weekly event that moves to another weekday leaves the old one, unless the input says how it repeats.
		if e.Repeat != nil && !input.Repeat.Set {
			old := isoWeekday(e.StartsAt.Time().In(e.series().local()))
			repeat := *e.Repeat
			repeat.Days = slices.DeleteFunc(slices.Clone(repeat.Days), func(day int) bool { return day == old })
			e.Repeat = &repeat
		}
		// Without a new end the event keeps its length.
		if input.EndsAt == nil {
			e.EndsAt += *input.StartsAt - e.StartsAt
		}
		e.StartsAt = *input.StartsAt
	}
	if input.EndsAt != nil {
		e.EndsAt = *input.EndsAt
	}
	if e.EndsAt <= e.StartsAt || e.EndsAt-e.StartsAt > lengthMaxMs {
		return invalid("ends_at")
	}
	if e.AllDay && (e.StartsAt%dayMs != 0 || e.EndsAt%dayMs != 0) {
		return invalid("starts_at")
	}
	if input.Repeat.Set {
		e.Repeat = input.Repeat.Value
	}
	if e.Repeat != nil {
		repeat, err := e.Repeat.check(e.series())
		if err != nil {
			return err
		}
		e.Repeat = repeat
	}
	if input.ReminderMinutes.Set {
		e.ReminderMinutes = input.ReminderMinutes.Value
	}
	if minutes := e.ReminderMinutes; minutes != nil && (*minutes > reminderHigh || *minutes < 0 && !e.AllDay || *minutes < reminderLow) {
		return invalid("reminder_minutes")
	}
	return nil
}

// save writes the event's row, its people and its next reminder.
func save(ctx context.Context, tx *sql.Tx, workspaceID, actorID id.ID, e *Event, people *[]id.ID, isNew bool,
	now timestamp.Millis) error {
	times := e.series()
	var every, until *string
	interval, days := int64(1), []int{}
	if e.Repeat != nil {
		every, until, interval, days = &e.Repeat.Every, e.Repeat.Until, e.Repeat.Interval, e.Repeat.Days
	}
	daysText, err := jsonx.Marshal(days)
	if err != nil {
		return err
	}
	var remindAt *timestamp.Millis
	if e.ReminderMinutes != nil {
		remindAt, _ = times.nextReminder(now, *e.ReminderMinutes)
	}
	flag := map[bool]int64{true: 1}
	args := []any{e.CalendarID, e.Title, e.Description, e.Location, flag[e.AllDay], e.StartsAt, e.EndsAt, e.Timezone,
		flag[e.Busy], every, interval, string(daysText), until, times.lastEnd(), e.ReminderMinutes, remindAt, now, e.ID}
	query := "UPDATE calendar_events SET calendar_id = $1, title = $2, description = $3, location = $4, all_day = $5, " +
		"starts_at = $6, ends_at = $7, timezone = $8, busy = $9, repeat_every = $10, repeat_interval = $11, " +
		"repeat_days = $12, repeat_until = $13, last_ends_at = $14, reminder_minutes = $15, remind_at = $16, " +
		"updated_at = $17, version = version + 1 WHERE id = $18"
	if isNew {
		query = "INSERT INTO calendar_events (calendar_id, title, description, location, all_day, starts_at, ends_at, " +
			"timezone, busy, repeat_every, repeat_interval, repeat_days, repeat_until, last_ends_at, reminder_minutes, " +
			"remind_at, updated_at, id, workspace_id, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, " +
			"$10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $17)"
		args = append(args, workspaceID, actorID)
	}
	if _, err := tx.ExecContext(ctx, query, args...); err != nil {
		return err
	}
	if people == nil {
		return nil
	}
	return savePeople(ctx, tx, workspaceID, actorID, e, *people, now)
}

// savePeople makes people the members the event is for; the new ones get a notice.
func savePeople(ctx context.Context, tx *sql.Tx, workspaceID, actorID id.ID, e *Event, people []id.ID, now timestamp.Millis) error {
	if len(people) > peopleMax {
		return invalid("people_ids")
	}
	before := map[id.ID]bool{}
	for _, person := range e.People {
		before[person.UserID] = true
		if !slices.Contains(people, person.UserID) {
			if _, err := tx.ExecContext(ctx, "DELETE FROM calendar_event_people WHERE event_id = $1 AND user_id = $2",
				e.ID, person.UserID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM notifications WHERE event_id = $1 AND recipient_user_id = $2",
				e.ID, person.UserID); err != nil {
				return err
			}
		}
	}
	for _, userID := range people {
		if before[userID] {
			continue
		}
		before[userID] = true
		// Guests of the workspace have only chat.
		if member, err := access.Actor(ctx, tx, workspaceID, userID); err != nil {
			return err
		} else if member == nil {
			return invalid("people_ids")
		}
		response := "pending"
		if userID == actorID {
			response = "accepted"
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO calendar_event_people (event_id, workspace_id, user_id, response) "+
			"VALUES ($1, $2, $3, $4)", e.ID, workspaceID, userID, response); err != nil {
			return err
		}
		if userID == actorID {
			continue
		}
		if err := notify(ctx, tx, workspaceID, userID, actorID, "event_invited", e.ID, e.StartsAt,
			"event_invited:"+e.ID.String()+":"+userID.String(), now); err != nil {
			return err
		}
	}
	return nil
}

func notify(ctx context.Context, tx *sql.Tx, workspaceID, userID, actorID id.ID, kind string, eventID id.ID,
	startsAt timestamp.Millis, dedupe string, now timestamp.Millis) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO notifications (id, workspace_id, recipient_user_id, actor_user_id, kind, "+
		"event_id, event_starts_at, dedupe_key, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) "+
		"ON CONFLICT (dedupe_key) DO NOTHING", id.New(), workspaceID, userID, actorID, kind, eventID, startsAt, dedupe, now)
	return err
}

// CreateEvent makes an event. Title, StartsAt and EndsAt are required.
func (s *Store) CreateEvent(ctx context.Context, workspaceID, actorID id.ID, input Input, requestID string,
	now timestamp.Millis) (Event, error) {
	if input.StartsAt == nil {
		return Event{}, invalid("starts_at")
	}
	if input.EndsAt == nil {
		return Event{}, invalid("ends_at")
	}
	if input.CalendarID == nil {
		list, err := s.Calendars(ctx, workspaceID, actorID, now)
		if err != nil {
			return Event{}, err
		}
		input.CalendarID = &list.Items[0].ID
	}
	return write(ctx, s, workspaceID, actorID, func(tx *sql.Tx, actor *policy.Actor) (Event, error) {
		if _, err := calendar(ctx, tx, workspaceID, *input.CalendarID, actor); err != nil {
			if errors.Is(err, ErrNotFound) {
				return Event{}, invalid("calendar_id")
			}
			return Event{}, err
		}
		var zone sql.NullString
		if err := tx.QueryRowContext(ctx, "SELECT timezone FROM users WHERE id = $1", actorID).Scan(&zone); err != nil {
			return Event{}, err
		}
		created := Event{ID: id.New(), CalendarID: *input.CalendarID, Timezone: "UTC",
			Busy: input.AllDay == nil || !*input.AllDay}
		if _, ok := loadZone(zone.String); ok {
			created.Timezone = zone.String
		}
		if err := created.apply(input); err != nil {
			return Event{}, err
		}
		people := []id.ID{}
		if input.PeopleIDs != nil {
			people = *input.PeopleIDs
		}
		if err := save(ctx, tx, workspaceID, actorID, &created, &people, true, now); err != nil {
			return Event{}, err
		}
		if err := audit.RecordMutation(ctx, tx, workspaceID, actorID, "calendar_event.created", "calendar_event", created.ID,
			requestID, now); err != nil {
			return Event{}, err
		}
		return event(ctx, tx, workspaceID, created.ID, actorID)
	})
}

// editable is the event with its expected version when the actor may change it.
func editable(ctx context.Context, tx *sql.Tx, workspaceID, actorID, eventID id.ID, expected uint64) (Event, error) {
	current, err := event(ctx, tx, workspaceID, eventID, actorID)
	if err != nil {
		return Event{}, err
	}
	if !current.CanEdit {
		return Event{}, ErrForbidden
	}
	if current.Version != expected {
		return Event{}, &VersionConflictError{Current: current}
	}
	return current, nil
}

// skip leaves the occurrence of day out of the series and returns its start.
func skip(ctx context.Context, tx *sql.Tx, series *Event, day string, now timestamp.Millis) (timestamp.Millis, error) {
	if series.Repeat == nil {
		return 0, invalid("occurrence")
	}
	start, ok := series.series().has(day)
	if !ok {
		return 0, ErrNotFound
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO calendar_event_skips (event_id, day) VALUES ($1, $2)", series.ID, day); err != nil {
		return 0, err
	}
	series.skips[day] = true
	var remindAt *timestamp.Millis
	if series.ReminderMinutes != nil {
		remindAt, _ = series.series().nextReminder(now, *series.ReminderMinutes)
	}
	_, err := tx.ExecContext(ctx, "UPDATE calendar_events SET remind_at = $1, updated_at = $2, version = version + 1 WHERE id = $3",
		remindAt, now, series.ID)
	return start, err
}

// UpdateEvent changes an event, with all its occurrences; or with occurrence (its day) only that one, which becomes an
// event of its own.
func (s *Store) UpdateEvent(ctx context.Context, workspaceID, actorID, eventID id.ID, occurrence *string, expected uint64,
	input Input, requestID string, now timestamp.Millis) (Event, error) {
	return write(ctx, s, workspaceID, actorID, func(tx *sql.Tx, actor *policy.Actor) (Event, error) {
		current, err := editable(ctx, tx, workspaceID, actorID, eventID, expected)
		if err != nil {
			return Event{}, err
		}
		if input.CalendarID != nil {
			if _, err := calendar(ctx, tx, workspaceID, *input.CalendarID, actor); err != nil {
				if errors.Is(err, ErrNotFound) {
					return Event{}, invalid("calendar_id")
				}
				return Event{}, err
			}
			current.CalendarID = *input.CalendarID
		}
		people := input.PeopleIDs
		if occurrence != nil {
			start, err := skip(ctx, tx, &current, *occurrence, now)
			if err != nil {
				return Event{}, err
			}
			answers := current.People
			current.EndsAt += start - current.StartsAt
			current.StartsAt, current.Repeat, current.ID = start, nil, id.New()
			current.People, current.skips = []Person{}, map[string]bool{}
			// The change below must not make it repeat again by accident.
			input.Repeat = httpx.Patch[Repeat]{}
			if err := current.apply(input); err != nil {
				return Event{}, err
			}
			if err := save(ctx, tx, workspaceID, actorID, &current, nil, true, now); err != nil {
				return Event{}, err
			}
			// The people come along with their answers, without a second invitation.
			for _, person := range answers {
				if _, err := tx.ExecContext(ctx, "INSERT INTO calendar_event_people (event_id, workspace_id, user_id, response) "+
					"VALUES ($1, $2, $3, $4)", current.ID, workspaceID, person.UserID, person.Response); err != nil {
					return Event{}, err
				}
			}
			current.People = answers
			if people != nil {
				err = savePeople(ctx, tx, workspaceID, actorID, &current, *people, now)
			}
			if err != nil {
				return Event{}, err
			}
		} else {
			if err := current.apply(input); err != nil {
				return Event{}, err
			}
			// The left-out days go with the repeat, else they would hide the one event that is left.
			if current.Repeat == nil && len(current.skips) > 0 {
				if _, err := tx.ExecContext(ctx, "DELETE FROM calendar_event_skips WHERE event_id = $1", eventID); err != nil {
					return Event{}, err
				}
				current.skips = map[string]bool{}
			}
			if err := save(ctx, tx, workspaceID, actorID, &current, people, false, now); err != nil {
				return Event{}, err
			}
		}
		if err := audit.RecordMutation(ctx, tx, workspaceID, actorID, "calendar_event.updated", "calendar_event", eventID,
			requestID, now); err != nil {
			return Event{}, err
		}
		return event(ctx, tx, workspaceID, current.ID, actorID)
	})
}

// DeleteEvent deletes an event with all its occurrences, or with occurrence (its day) only that one.
func (s *Store) DeleteEvent(ctx context.Context, workspaceID, actorID, eventID id.ID, occurrence *string, expected uint64,
	requestID string, now timestamp.Millis) error {
	_, err := write(ctx, s, workspaceID, actorID, func(tx *sql.Tx, _ *policy.Actor) (struct{}, error) {
		current, err := editable(ctx, tx, workspaceID, actorID, eventID, expected)
		if err != nil {
			return struct{}{}, err
		}
		if occurrence != nil {
			_, err = skip(ctx, tx, &current, *occurrence, now)
		} else {
			_, err = tx.ExecContext(ctx, "DELETE FROM calendar_events WHERE id = $1", eventID)
		}
		if err != nil {
			return struct{}{}, err
		}
		return struct{}{}, audit.RecordMutation(ctx, tx, workspaceID, actorID, "calendar_event.deleted", "calendar_event",
			eventID, requestID, now)
	})
	return err
}

// Respond answers an event the caller is one of the people of.
func (s *Store) Respond(ctx context.Context, workspaceID, actorID, eventID id.ID, response, requestID string,
	now timestamp.Millis) (Event, error) {
	if response != "accepted" && response != "declined" {
		return Event{}, invalid("response")
	}
	return write(ctx, s, workspaceID, actorID, func(tx *sql.Tx, _ *policy.Actor) (Event, error) {
		result, err := tx.ExecContext(ctx, "UPDATE calendar_event_people SET response = $1 WHERE event_id = $2 "+
			"AND workspace_id = $3 AND user_id = $4", response, eventID, workspaceID, actorID)
		if err != nil {
			return Event{}, err
		}
		if changed, err := result.RowsAffected(); err != nil {
			return Event{}, err
		} else if changed == 0 {
			return Event{}, ErrNotFound
		}
		if err := audit.RecordMutation(ctx, tx, workspaceID, actorID, "calendar_event.answered", "calendar_event", eventID,
			requestID, now); err != nil {
			return Event{}, err
		}
		return event(ctx, tx, workspaceID, eventID, actorID)
	})
}

// ParseDay reads YYYY-MM-DD as the UTC midnight that all-day events use.
func ParseDay(text string) (timestamp.Millis, bool) {
	day, err := time.Parse(dayLayout, strings.TrimSpace(text))
	return timestamp.Millis(day.UnixMilli()), err == nil
}
