package calendar

import (
	"context"
	"database/sql"
	"log/slog"
	"time"

	"github.com/coollabsio/orbit/server/internal/live"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
)

const (
	reminderInterval = 15 * time.Second
	reminderBatch    = 100
	// A reminder this late (the server was down) is dropped.
	reminderLateMs = 60 * 60_000
)

// RunReminders adds the reminders that are due to the inbox, which pushes them, until ctx ends. Every server runs it:
// the workspace lock and the dedupe key make each reminder come once.
func (s *Store) RunReminders(ctx context.Context) error {
	for {
		count, err := s.SendReminders(ctx, timestamp.Now())
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			slog.Warn("calendar reminders", "error", err.Error())
		} else if count == reminderBatch {
			continue
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(reminderInterval):
		}
	}
}

// SendReminders sends the reminders that are due at now and plans the next one of each event. It returns how many
// events it looked at.
func (s *Store) SendReminders(ctx context.Context, now timestamp.Millis) (int, error) {
	rows, err := s.db.Pool().QueryContext(ctx, "SELECT id, workspace_id FROM calendar_events WHERE remind_at <= $1 "+
		"ORDER BY remind_at, id LIMIT $2", now, int64(reminderBatch))
	if err != nil {
		return 0, err
	}
	var due [][2]id.ID
	for rows.Next() {
		var pair [2]id.ID
		if err := rows.Scan(&pair[0], &pair[1]); err != nil {
			rows.Close()
			return 0, err
		}
		due = append(due, pair)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, pair := range due {
		if err := s.remind(ctx, pair[0], pair[1], now); err != nil {
			return 0, err
		}
	}
	return len(due), nil
}

func (s *Store) remind(ctx context.Context, eventID, workspaceID id.ID, now timestamp.Millis) error {
	tx, err := s.db.WorkspaceTransaction(ctx, workspaceID.String())
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var remindAt sql.NullInt64
	events, err := loadEvents(ctx, tx, id.ID{}, "SELECT "+eventColumns+eventFrom+"WHERE e.id = $1 AND e.remind_at <= $2",
		eventID, now)
	if err != nil || len(events) == 0 {
		return err // another server did it, or the event is gone
	}
	e := events[0]
	var trashed, owner *string
	if err := tx.QueryRowContext(ctx, "SELECT e.remind_at, c.owner_user_id, CAST(w.deleted_at AS TEXT) FROM calendar_events e "+
		"JOIN calendars c ON c.id = e.calendar_id JOIN workspaces w ON w.id = e.workspace_id WHERE e.id = $1", eventID).
		Scan(&remindAt, &owner, &trashed); err != nil {
		return err
	}
	due := timestamp.Millis(remindAt.Int64)
	var next *timestamp.Millis
	var notified []id.ID
	if e.ReminderMinutes != nil {
		// The occurrence this reminder is for: the planned one, or after an outage the first that is not too late.
		at, start := e.series().nextReminder(max(due-1, now-reminderLateMs), *e.ReminderMinutes)
		if at != nil && *at <= now && trashed == nil {
			for _, userID := range e.reminded(owner) {
				var member int64
				if err := tx.QueryRowContext(ctx, "SELECT CAST(COUNT(*) AS BIGINT) FROM memberships WHERE workspace_id = $1 AND user_id = $2",
					workspaceID, userID).Scan(&member); err != nil {
					return err
				}
				if member == 0 {
					continue
				}
				if err := notify(ctx, tx, workspaceID, userID, e.CreatedBy, "event_reminder", eventID, *start,
					"event_reminder:"+eventID.String()+":"+start.String()+":"+userID.String(), now); err != nil {
					return err
				}
				notified = append(notified, userID)
			}
		}
		next, _ = e.series().nextReminder(now, *e.ReminderMinutes)
	}
	if _, err := tx.ExecContext(ctx, "UPDATE calendar_events SET remind_at = $1 WHERE id = $2", next, eventID); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	// A reminder writes no audit row, which is what refreshes an open inbox for the other notices.
	if len(notified) > 0 {
		live.Of(s.db).Signal(workspaceID, live.Users(notified...), "inbox", map[string]any{"type": "changed"})
	}
	return nil
}

// reminded is who gets the reminder: the owner of a personal calendar, else who made the event, and its people who did
// not decline.
func (e *Event) reminded(owner *string) []id.ID {
	host := e.CreatedBy
	if owner != nil {
		if parsed, err := id.Parse(*owner); err == nil {
			host = parsed
		}
	}
	users, declined := []id.ID{}, false
	for _, person := range e.People {
		if person.Response == "declined" {
			declined = declined || person.UserID == host
			continue
		}
		if person.UserID != host {
			users = append(users, person.UserID)
		}
	}
	if !declined {
		users = append(users, host)
	}
	return users
}
