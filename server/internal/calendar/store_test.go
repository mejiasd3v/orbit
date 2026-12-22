package calendar

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/coollabsio/orbit/server/internal/httpx"
	"github.com/coollabsio/orbit/server/internal/live"
	"github.com/coollabsio/orbit/server/internal/platform/db"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
	"github.com/coollabsio/orbit/server/internal/testdb"
)

type fixture struct {
	t              *testing.T
	ctx            context.Context
	database       *db.Database
	store          *Store
	workspace      id.ID
	ann, bob, carl id.ID
	guest          id.ID
	now            timestamp.Millis
}

func eachBackend(t *testing.T, test func(f *fixture)) {
	testdb.EachBackend(t, func(t *testing.T, database *db.Database) {
		f := &fixture{t: t, ctx: context.Background(), database: database, store: NewStore(database), now: at("2027-01-04T08:00:00Z")}
		owner := testdb.User(t, database, "owner@example.com")
		f.workspace = testdb.Workspace(t, database, owner, "Orbit")
		for email, user := range map[string]*id.ID{"ann@example.com": &f.ann, "bob@example.com": &f.bob, "carl@example.com": &f.carl} {
			*user = testdb.User(t, database, email)
			testdb.Member(t, database, f.workspace, *user, "member")
		}
		f.guest = testdb.User(t, database, "guest@example.com")
		testdb.Member(t, database, f.workspace, f.guest, "guest")
		test(f)
	})
}

func (f *fixture) create(user id.ID, title, start, end string, change func(*Input)) Event {
	f.t.Helper()
	from, to := at(start), at(end)
	input := Input{Title: &title, StartsAt: &from, EndsAt: &to}
	if change != nil {
		change(&input)
	}
	event, err := f.store.CreateEvent(f.ctx, f.workspace, user, input, "request", f.now)
	if err != nil {
		f.t.Fatal(err)
	}
	return event
}

// titles is the titles of what user sees in January 2027, with the day of each.
func (f *fixture) titles(user id.ID) string {
	f.t.Helper()
	events, err := f.store.Events(f.ctx, f.workspace, user, at("2027-01-01T00:00:00Z"), at("2027-02-01T00:00:00Z"))
	if err != nil {
		f.t.Fatal(err)
	}
	text := ""
	for _, event := range events {
		text += event.Title + event.StartsAt.Time().Format("02 ")
	}
	return text
}

func (f *fixture) count(query string, args ...any) int64 {
	f.t.Helper()
	var count int64
	if err := f.database.Pool().QueryRowContext(f.ctx, "SELECT CAST(COUNT(*) AS BIGINT) FROM "+query, args...).Scan(&count); err != nil {
		f.t.Fatal(err)
	}
	return count
}

func TestWhoSeesAndChangesEvents(t *testing.T) {
	eachBackend(t, func(f *fixture) {
		team, err := f.store.CreateCalendar(f.ctx, f.workspace, f.ann, "Team", "#FF0000", "request", f.now)
		if err != nil || team.Color != "#ff0000" || team.Personal {
			f.t.Fatalf("team %+v %v", team, err)
		}
		shared := f.create(f.ann, "shared", "2027-01-05T09:00:00Z", "2027-01-05T10:00:00Z", func(i *Input) { i.CalendarID = &team.ID })
		private := f.create(f.ann, "private", "2027-01-06T09:00:00Z", "2027-01-06T10:00:00Z", nil)
		invited := f.create(f.ann, "invited", "2027-01-07T09:00:00Z", "2027-01-07T10:00:00Z", func(i *Input) { i.PeopleIDs = &[]id.ID{f.bob, f.ann} })
		if a, b, c := f.titles(f.ann), f.titles(f.bob), f.titles(f.carl); a != "shared05 private06 invited07 " ||
			b != "shared05 invited07 " || c != "shared05 " {
			f.t.Errorf("ann %q, bob %q, carl %q", a, b, c)
		}
		if _, err := f.store.Events(f.ctx, f.workspace, f.guest, 0, 1); !errors.Is(err, ErrNotFound) {
			f.t.Errorf("a guest reads the calendar: %v", err)
		}
		if n := f.count("notifications WHERE kind = 'event_invited' AND recipient_user_id = $1", f.bob); n != 1 ||
			f.count("notifications") != 1 {
			f.t.Errorf("%d invitations", n)
		}

		title := "changed"
		change := func(user, event id.ID, version uint64) error {
			_, err := f.store.UpdateEvent(f.ctx, f.workspace, user, event, nil, version, Input{Title: &title}, "request", f.now)
			return err
		}
		if err := change(f.carl, shared.ID, 0); err != nil {
			f.t.Errorf("a member changes a shared event: %v", err)
		}
		if err := change(f.carl, private.ID, 0); !errors.Is(err, ErrNotFound) {
			f.t.Errorf("another member's private event: %v", err)
		}
		if err := change(f.bob, invited.ID, 0); !errors.Is(err, ErrForbidden) {
			f.t.Errorf("an invited member changes the event: %v", err)
		}
		var conflict *VersionConflictError
		if err := change(f.ann, shared.ID, 0); !errors.As(err, &conflict) || conflict.Current.Version != 1 {
			f.t.Errorf("a stale version: %v", err)
		}
		// Nobody puts an event in another member's calendar.
		if _, err := f.store.UpdateEvent(f.ctx, f.workspace, f.carl, shared.ID, nil, 1, Input{CalendarID: &private.CalendarID},
			"request", f.now); err == nil || err.Error() != invalid("calendar_id").Error() {
			f.t.Errorf("move to another member's calendar: %v", err)
		}
		if err := f.store.DeleteCalendar(f.ctx, f.workspace, f.bob, team.ID, "request", f.now); !errors.Is(err, ErrForbidden) {
			f.t.Errorf("a member deletes a calendar of another: %v", err)
		}

		// Without a place in the event, neither the event nor its notice is left.
		if _, err := f.store.UpdateEvent(f.ctx, f.workspace, f.ann, invited.ID, nil, 0, Input{PeopleIDs: &[]id.ID{}}, "request", f.now); err != nil {
			f.t.Fatal(err)
		}
		if f.titles(f.bob) != "changed05 " || f.count("notifications") != 0 {
			f.t.Errorf("after the removal: %q", f.titles(f.bob))
		}
	})
}

func TestChangeOneOccurrence(t *testing.T) {
	eachBackend(t, func(f *fixture) {
		weekly := func(i *Input) {
			i.Repeat = httpx.Patch[Repeat]{Set: true, Value: &Repeat{Every: "week"}}
			i.PeopleIDs = &[]id.ID{f.bob}
		}
		event := f.create(f.ann, "weekly", "2027-01-05T09:00:00Z", "2027-01-05T10:00:00Z", weekly)
		if _, err := f.store.Respond(f.ctx, f.workspace, f.bob, event.ID, "accepted", "request", f.now); err != nil {
			f.t.Fatal(err)
		}
		day, title, later := "2027-01-12", "moved", at("2027-01-13T15:00:00Z")
		one, err := f.store.UpdateEvent(f.ctx, f.workspace, f.ann, event.ID, &day, event.Version,
			Input{Title: &title, StartsAt: &later}, "request", f.now)
		if err != nil || one.ID == event.ID || one.Repeat != nil || one.EndsAt != later+3_600_000 || len(one.People) != 1 ||
			one.People[0].Response != "accepted" {
			f.t.Fatalf("one occurrence %+v %v", one, err)
		}
		if got := f.titles(f.bob); got != "weekly05 moved13 weekly19 weekly26 " || f.count("notifications") != 1 {
			f.t.Errorf("%q, %d notices", got, f.count("notifications"))
		}
		if _, err := f.store.UpdateEvent(f.ctx, f.workspace, f.ann, event.ID, &day, event.Version+1, Input{}, "request", f.now); !errors.Is(err, ErrNotFound) {
			f.t.Errorf("the same occurrence again: %v", err)
		}
		day = "2027-01-19"
		if err := f.store.DeleteEvent(f.ctx, f.workspace, f.ann, event.ID, &day, event.Version+1, "request", f.now); err != nil {
			f.t.Fatal(err)
		}
		// All of it moves to Wednesday; the days left out were Tuesdays.
		wednesday := at("2027-01-06T09:00:00Z")
		if _, err := f.store.UpdateEvent(f.ctx, f.workspace, f.ann, event.ID, nil, event.Version+2, Input{StartsAt: &wednesday}, "request", f.now); err != nil {
			f.t.Fatal(err)
		}
		if got := f.titles(f.ann); got != "weekly06 weekly13 moved13 weekly20 weekly27 " {
			f.t.Errorf("after the move: %q", got)
		}

		// Its first day left out, then no longer repeating: the event is still there.
		once := f.create(f.carl, "once", "2027-01-05T09:00:00Z", "2027-01-05T10:00:00Z", weekly)
		day = "2027-01-05"
		if err := f.store.DeleteEvent(f.ctx, f.workspace, f.carl, once.ID, &day, once.Version, "request", f.now); err != nil {
			f.t.Fatal(err)
		}
		if _, err := f.store.UpdateEvent(f.ctx, f.workspace, f.carl, once.ID, nil, once.Version+1,
			Input{Repeat: httpx.Patch[Repeat]{Set: true}}, "request", f.now); err != nil {
			f.t.Fatal(err)
		}
		if got := f.titles(f.carl); got != "once05 " {
			f.t.Errorf("no longer repeating: %q", got)
		}
	})
}

func TestRemindersComeOnce(t *testing.T) {
	eachBackend(t, func(f *fixture) {
		minutes := int64(10)
		event := f.create(f.ann, "daily", "2027-01-05T09:00:00Z", "2027-01-05T10:00:00Z", func(i *Input) {
			i.Repeat = httpx.Patch[Repeat]{Set: true, Value: &Repeat{Every: "day"}}
			i.ReminderMinutes = httpx.Patch[int64]{Set: true, Value: &minutes}
			i.PeopleIDs = &[]id.ID{f.bob, f.carl}
		})
		if _, err := f.store.Respond(f.ctx, f.workspace, f.carl, event.ID, "declined", "request", f.now); err != nil {
			f.t.Fatal(err)
		}
		reminders := func(when string, want int64) {
			f.t.Helper()
			if _, err := f.store.SendReminders(f.ctx, at(when)); err != nil {
				f.t.Fatal(err)
			}
			if got := f.count("notifications WHERE kind = 'event_reminder'"); got != want {
				f.t.Errorf("%s: %d reminders, want %d", when, got, want)
			}
		}
		tab := live.Of(f.database).Connect(f.workspace, f.bob, false, live.DefaultStatus())
		reminders("2027-01-05T08:49:59Z", 0)
		reminders("2027-01-05T08:50:10Z", 2) // Ann and Bob; Carl declined
		select {
		case frame := <-tab.Frames:
			if !strings.Contains(frame.Text, `"inbox"`) {
				f.t.Errorf("an open tab got %s", frame.Text)
			}
		default:
			f.t.Error("an open tab does not hear of the reminder")
		}
		reminders("2027-01-05T08:50:20Z", 2)
		reminders("2027-01-06T12:00:00Z", 2) // three hours late: dropped
		reminders("2027-01-07T08:50:00Z", 4)
		if f.count("notifications WHERE kind = 'event_reminder' AND event_starts_at = $1", at("2027-01-07T09:00:00Z")) != 2 {
			f.t.Error("the reminder names another occurrence")
		}
		// The server was down since the 7th: the reminder of the 8th is too late, that of the 9th is not.
		reminders("2027-01-09T09:20:00Z", 6)
		reminders("2027-01-09T09:20:15Z", 6)
		if f.count("notifications WHERE kind = 'event_reminder' AND event_starts_at = $1", at("2027-01-09T09:00:00Z")) != 2 {
			f.t.Error("after an outage the reminder names another occurrence")
		}
	})
}

func TestRangeHasTheTasksTheReaderSees(t *testing.T) {
	eachBackend(t, func(f *fixture) {
		exec := func(query string, args ...any) {
			f.t.Helper()
			if _, err := f.database.Pool().ExecContext(f.ctx, query, args...); err != nil {
				f.t.Fatal(err)
			}
		}
		task := func(title string, private int64, start, due any) {
			project, status := id.New(), id.New()
			exec("INSERT INTO projects (id, workspace_id, name, project_key, color, private, created_at, updated_at) "+
				"VALUES ($1, $2, $3, $4, '#ffffff', $5, 1, 1)", project, f.workspace, title, title, private)
			exec("INSERT INTO task_statuses (id, workspace_id, project_id, name, description, color, category, position, "+
				"created_at, updated_at) VALUES ($1, $2, $3, 'Todo', '', '#aaaaaa', 'unstarted', 0, 1, 1)", status, f.workspace, project)
			taskID := id.New()
			exec("INSERT INTO tasks (id, workspace_id, project_id, status_id, title, creator_id, due_start_at, due_at, created_at, "+
				"updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, 1)", taskID, f.workspace, project, status, title, f.ann, start, due)
			exec("INSERT INTO task_assignees (task_id, membership_id, user_id) SELECT $1, id, user_id FROM memberships "+
				"WHERE workspace_id = $2 AND user_id = $3", taskID, f.workspace, f.ann)
		}
		inside, before, after := at("2027-01-05T12:00:00Z"), at("2026-12-20T12:00:00Z"), at("2027-02-20T12:00:00Z")
		task("DUE", 0, nil, inside)
		task("OLD", 0, nil, before)
		task("LONG", 0, before, after) // a range that covers all of January
		task("NONE", 0, nil, nil)
		task("SECRET", 1, nil, inside)
		found, err := f.store.Range(f.ctx, f.workspace, f.bob, at("2027-01-01T00:00:00Z"), at("2027-02-01T00:00:00Z"))
		if err != nil {
			f.t.Fatal(err)
		}
		if len(found.Tasks) != 2 || found.Tasks[0].Title != "DUE" || found.Tasks[1].Title != "LONG" ||
			found.Tasks[0].ProjectKey != "DUE" || len(found.Tasks[0].AssigneeIDs) != 1 || found.Tasks[0].AssigneeIDs[0] != f.ann {
			f.t.Errorf("tasks %+v", found.Tasks)
		}
		if found.Bookings == nil || found.Events == nil {
			f.t.Error("an empty list is null")
		}
	})
}
