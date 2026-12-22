package calendar

// What booking pages and the calendar know of each other: the bookings a member sees between their events, and the times
// in which their events leave them no room.

import (
	"context"
	"time"

	"github.com/coollabsio/orbit/server/internal/platform/db"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
)

// Booking is a confirmed booking of one of the caller's booking pages.
type Booking struct {
	ID        id.ID            `json:"id"`
	Title     string           `json:"title"`
	GuestName string           `json:"guest_name"`
	Location  string           `json:"location"`
	StartsAt  timestamp.Millis `json:"starts_at"`
	EndsAt    timestamp.Millis `json:"ends_at"`
	// The mail thread of its confirmation; null until it is sent.
	ThreadID *id.ID `json:"thread_id"`
}

func bookingsIn(ctx context.Context, q db.Querier, workspaceID, actorID id.ID, from, to timestamp.Millis) ([]Booking, error) {
	rows, err := q.QueryContext(ctx, "SELECT b.id, b.title, b.guest_name, b.location, b.starts_at, b.ends_at, "+
		"(SELECT tm.thread_id FROM mail_outbound o JOIN mail_thread_messages tm ON tm.message_id = o.message_id "+
		"AND tm.mailbox_id = o.mailbox_id WHERE o.id = b.outbound_id) FROM mail_bookings b "+
		"JOIN memberships m ON m.id = b.membership_id WHERE b.workspace_id = $1 AND m.user_id = $2 "+
		"AND b.status = 'confirmed' AND b.starts_at < $3 AND b.ends_at > $4 ORDER BY b.starts_at, b.id",
		workspaceID, actorID, to, from)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	bookings := []Booking{}
	for rows.Next() {
		var b Booking
		if err := rows.Scan(&b.ID, &b.Title, &b.GuestName, &b.Location, &b.StartsAt, &b.EndsAt, &b.ThreadID); err != nil {
			return nil, err
		}
		bookings = append(bookings, b)
	}
	return bookings, rows.Err()
}

// Span is a time that is taken.
type Span struct{ Start, End timestamp.Millis }

// Busy is the times in [from, to) in which a member is taken: busy events of their personal calendar and busy events
// they are one of the people of, unless they declined. An all-day event takes its days in its own zone.
func Busy(ctx context.Context, q db.Querier, workspaceID, userID id.ID, from, to timestamp.Millis) ([]Span, error) {
	// A day more on each side: the days of an all-day event are stored as UTC days.
	events, err := loadEvents(ctx, q, userID, "SELECT "+eventColumns+eventFrom+"WHERE e.workspace_id = $1 AND e.busy = 1 "+
		"AND e.starts_at < $2 AND (e.last_ends_at IS NULL OR e.last_ends_at > $3) AND "+
		"NOT EXISTS (SELECT 1 FROM calendar_event_people p WHERE p.event_id = e.id AND p.user_id = $4 AND p.response = 'declined') "+
		"AND (c.owner_user_id = $4 OR EXISTS (SELECT 1 FROM calendar_event_people p WHERE p.event_id = e.id AND p.user_id = $4))",
		workspaceID, to+dayMs, from-dayMs, userID)
	if err != nil {
		return nil, err
	}
	spans := []Span{}
	for _, one := range occurrences(events, from-dayMs, to+dayMs) {
		span := Span{one.StartsAt, one.EndsAt}
		if zone, ok := loadZone(one.Timezone); ok && one.AllDay {
			midnight := func(at timestamp.Millis) timestamp.Millis {
				day := at.Time()
				return timestamp.Millis(time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, zone).UnixMilli())
			}
			span = Span{midnight(span.Start), midnight(span.End)}
		}
		if span.Start < to && span.End > from {
			spans = append(spans, span)
		}
	}
	return spans, nil
}
