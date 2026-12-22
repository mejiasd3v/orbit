// Package calendar is the workspace calendar: personal and shared calendars, events with people, repeats and
// reminders, and the times other features need to know about.
//
// Who sees an event: everybody (guests of the workspace excluded) when its calendar is shared, the owner of a personal
// calendar, and the people of the event. Who changes it: every member in a shared calendar, only the owner in a
// personal one. The people of an event answer it for themselves.
//
// Repeats. An event is stored once, and its occurrences are computed (repeat.go). A change of one occurrence leaves its
// day out of the series (calendar_event_skips) and makes an event of its own.
package calendar

import (
	"context"
	"database/sql"
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/coollabsio/orbit/server/internal/access"
	"github.com/coollabsio/orbit/server/internal/audit"
	"github.com/coollabsio/orbit/server/internal/platform/db"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
	"github.com/coollabsio/orbit/server/internal/policy"
)

const (
	personalName  = "Personal"
	personalColor = "#6366f1"
	calendarsMax  = 100
)

var (
	ErrNotFound  = errors.New("calendar: not found")
	ErrForbidden = errors.New("calendar: forbidden")
	// ErrLimit: the workspace has calendarsMax calendars.
	ErrLimit = errors.New("calendar: too many calendars")
)

// InvalidError is an input field that cannot be saved.
type InvalidError struct{ Field string }

func (e *InvalidError) Error() string { return "calendar: invalid " + e.Field }

func invalid(field string) error { return &InvalidError{Field: field} }

// VersionConflictError is a stale expected_version; Current is the event as it is now.
type VersionConflictError struct{ Current Event }

func (*VersionConflictError) Error() string { return "calendar: stale version" }

type Store struct{ db *db.Database }

func NewStore(database *db.Database) *Store { return &Store{db: database} }

// Calendar is one calendar the caller sees.
type Calendar struct {
	ID   id.ID  `json:"id"`
	Name string `json:"name"`
	// #rrggbb, lower case.
	Color string `json:"color"`
	// The caller's own calendar, which nobody else sees; false for a shared one.
	Personal bool `json:"personal"`
	// The caller may rename and delete it: their own, one they made, or as an owner or admin.
	CanManage bool             `json:"can_manage"`
	CreatedAt timestamp.Millis `json:"created_at"`
	UpdatedAt timestamp.Millis `json:"updated_at"`

	createdBy id.ID
}

// List is the calendars of the caller.
type List struct {
	Items []Calendar `json:"items"`
}

func accessError(err error) error {
	if errors.Is(err, access.ErrNotFound) || errors.Is(err, access.ErrForbidden) {
		return ErrNotFound
	}
	return err
}

func canManage(actor *policy.Actor, personal bool, createdBy id.ID) bool {
	return personal || actor.UserID == createdBy || actor.Role == policy.Owner || actor.Role == policy.Admin
}

const calendarColumns = "id, name, color, owner_user_id IS NOT NULL, created_by, created_at, updated_at"

func scanCalendar(row interface{ Scan(...any) error }, actor *policy.Actor) (Calendar, error) {
	var c Calendar
	var personal db.Flag
	err := row.Scan(&c.ID, &c.Name, &c.Color, &personal, &c.createdBy, &c.CreatedAt, &c.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return c, ErrNotFound
	}
	c.Personal = bool(personal)
	c.CanManage = canManage(actor, c.Personal, c.createdBy)
	return c, err
}

// calendar is a calendar the actor sees and may put events in.
func calendar(ctx context.Context, q db.Querier, workspaceID, calendarID id.ID, actor *policy.Actor) (Calendar, error) {
	return scanCalendar(q.QueryRowContext(ctx, "SELECT "+calendarColumns+" FROM calendars WHERE id = $1 "+
		"AND workspace_id = $2 AND (owner_user_id IS NULL OR owner_user_id = $3)", calendarID, workspaceID, actor.UserID), actor)
}

// Calendars is the caller's personal calendar, then the shared ones by name. The first call makes the personal one.
func (s *Store) Calendars(ctx context.Context, workspaceID, actorID id.ID, now timestamp.Millis) (List, error) {
	pool := s.db.Pool()
	actor, err := access.Require(ctx, pool, workspaceID, actorID)
	if err != nil {
		return List{}, accessError(err)
	}
	for range 2 {
		list, err := listCalendars(ctx, pool, workspaceID, actor)
		if err != nil || len(list.Items) > 0 && list.Items[0].Personal {
			return list, err
		}
		if _, err := pool.ExecContext(ctx, "INSERT INTO calendars (id, workspace_id, owner_user_id, name, color, "+
			"created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $3, $6, $6) ON CONFLICT DO NOTHING",
			id.New(), workspaceID, actorID, personalName, personalColor, now); err != nil {
			return List{}, err
		}
	}
	return listCalendars(ctx, pool, workspaceID, actor)
}

func listCalendars(ctx context.Context, q db.Querier, workspaceID id.ID, actor *policy.Actor) (List, error) {
	rows, err := q.QueryContext(ctx, "SELECT "+calendarColumns+" FROM calendars WHERE workspace_id = $1 "+
		"AND (owner_user_id IS NULL OR owner_user_id = $2) "+
		"ORDER BY CASE WHEN owner_user_id IS NULL THEN 1 ELSE 0 END, lower(name), id", workspaceID, actor.UserID)
	if err != nil {
		return List{}, err
	}
	defer rows.Close()
	list := List{Items: []Calendar{}}
	for rows.Next() {
		c, err := scanCalendar(rows, actor)
		if err != nil {
			return List{}, err
		}
		list.Items = append(list.Items, c)
	}
	return list, rows.Err()
}

var colorPattern = regexp.MustCompile(`^#[0-9a-f]{6}$`)

func cleanCalendar(name, color *string) error {
	if name != nil {
		if *name = plain(*name, false); *name == "" || utf8.RuneCountInString(*name) > 80 {
			return invalid("name")
		}
	}
	if color != nil {
		if *color = strings.ToLower(*color); !colorPattern.MatchString(*color) {
			return invalid("color")
		}
	}
	return nil
}

// CreateCalendar makes a shared calendar.
func (s *Store) CreateCalendar(ctx context.Context, workspaceID, actorID id.ID, name, color, requestID string,
	now timestamp.Millis) (Calendar, error) {
	if err := cleanCalendar(&name, &color); err != nil {
		return Calendar{}, err
	}
	return write(ctx, s, workspaceID, actorID, func(tx *sql.Tx, actor *policy.Actor) (Calendar, error) {
		var count int64
		if err := tx.QueryRowContext(ctx, "SELECT CAST(COUNT(*) AS BIGINT) FROM calendars WHERE workspace_id = $1 "+
			"AND owner_user_id IS NULL", workspaceID).Scan(&count); err != nil {
			return Calendar{}, err
		}
		if count >= calendarsMax {
			return Calendar{}, ErrLimit
		}
		calendarID := id.New()
		if _, err := tx.ExecContext(ctx, "INSERT INTO calendars (id, workspace_id, name, color, created_by, created_at, "+
			"updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)", calendarID, workspaceID, name, color, actorID, now); err != nil {
			return Calendar{}, err
		}
		if err := audit.RecordMutation(ctx, tx, workspaceID, actorID, "calendar.created", "calendar", calendarID,
			requestID, now); err != nil {
			return Calendar{}, err
		}
		return calendar(ctx, tx, workspaceID, calendarID, actor)
	})
}

// UpdateCalendar renames or recolors a calendar.
func (s *Store) UpdateCalendar(ctx context.Context, workspaceID, actorID, calendarID id.ID, name, color *string,
	requestID string, now timestamp.Millis) (Calendar, error) {
	if err := cleanCalendar(name, color); err != nil {
		return Calendar{}, err
	}
	return write(ctx, s, workspaceID, actorID, func(tx *sql.Tx, actor *policy.Actor) (Calendar, error) {
		current, err := calendar(ctx, tx, workspaceID, calendarID, actor)
		if err != nil {
			return Calendar{}, err
		}
		if !current.CanManage {
			return Calendar{}, ErrForbidden
		}
		if _, err := tx.ExecContext(ctx, "UPDATE calendars SET name = COALESCE($1, name), color = COALESCE($2, color), "+
			"updated_at = $3 WHERE id = $4", name, color, now, calendarID); err != nil {
			return Calendar{}, err
		}
		if err := audit.RecordMutation(ctx, tx, workspaceID, actorID, "calendar.updated", "calendar", calendarID,
			requestID, now); err != nil {
			return Calendar{}, err
		}
		return calendar(ctx, tx, workspaceID, calendarID, actor)
	})
}

// DeleteCalendar deletes a shared calendar with its events. A personal calendar stays.
func (s *Store) DeleteCalendar(ctx context.Context, workspaceID, actorID, calendarID id.ID, requestID string,
	now timestamp.Millis) error {
	_, err := write(ctx, s, workspaceID, actorID, func(tx *sql.Tx, actor *policy.Actor) (struct{}, error) {
		current, err := calendar(ctx, tx, workspaceID, calendarID, actor)
		if err != nil {
			return struct{}{}, err
		}
		if current.Personal || !current.CanManage {
			return struct{}{}, ErrForbidden
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM calendars WHERE id = $1", calendarID); err != nil {
			return struct{}{}, err
		}
		return struct{}{}, audit.RecordMutation(ctx, tx, workspaceID, actorID, "calendar.deleted", "calendar", calendarID,
			requestID, now)
	})
	return err
}

// write runs change as a member in one write transaction of the workspace.
func write[T any](ctx context.Context, s *Store, workspaceID, actorID id.ID,
	change func(tx *sql.Tx, actor *policy.Actor) (T, error)) (T, error) {
	var none T
	tx, err := s.db.WorkspaceTransaction(ctx, workspaceID.String())
	if err != nil {
		return none, err
	}
	defer tx.Rollback()
	actor, err := access.Require(ctx, tx, workspaceID, actorID)
	if err != nil {
		return none, accessError(err)
	}
	result, err := change(tx, actor)
	if err != nil {
		return none, err
	}
	return result, tx.Commit()
}

// plain is text without control characters (line breaks stay with multiline), trimmed.
func plain(text string, multiline bool) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if r == '\n' && multiline || r >= 0x20 && r != 0x7f && !(r >= 0x80 && r <= 0x9f) {
			return r
		}
		return -1
	}, text))
}
