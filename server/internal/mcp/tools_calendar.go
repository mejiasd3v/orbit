package mcp

// Calendar tools (`calendar:read`, `calendar:write`): the calendars and events the connection's user sees.

import (
	"context"
	"encoding/json"

	"github.com/coollabsio/orbit/server/internal/calendar"
	"github.com/coollabsio/orbit/server/internal/httpx"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
	"github.com/coollabsio/orbit/server/internal/taskimport"
	"github.com/coollabsio/orbit/server/internal/tokenapi"
)

// instant is an RFC 3339 argument.
func instant(raw, field string) (timestamp.Millis, error) {
	ms, ok := taskimport.ParseInstantMillis(raw)
	if !ok {
		return 0, invalidParams(field + " must be an RFC 3339 time")
	}
	return timestamp.FromMillis(ms), nil
}

const calendarDayMs = 24 * 3_600_000

// calendarTimes reads start and end: both days (all day, the end day included), or both RFC 3339 times.
func calendarTimes(start, end *string, input *calendar.Input) error {
	for _, bound := range []struct {
		raw   *string
		field string
		at    **timestamp.Millis
		more  timestamp.Millis
	}{{start, "start", &input.StartsAt, 0}, {end, "end", &input.EndsAt, calendarDayMs}} {
		if bound.raw == nil {
			continue
		}
		at, allDay := calendar.ParseDay(*bound.raw)
		if allDay {
			at += bound.more
		} else {
			var err error
			if at, err = instant(*bound.raw, bound.field); err != nil {
				return invalidParams(bound.field + " must be a day (YYYY-MM-DD) or an RFC 3339 time")
			}
		}
		if input.AllDay != nil && *input.AllDay != allDay {
			return invalidParams("start and end must both be days or both be times")
		}
		input.AllDay, *bound.at = &allDay, &at
	}
	return nil
}

type calendarEventArgs struct {
	Title           *string                      `json:"title"`
	Start           *string                      `json:"start"`
	End             *string                      `json:"end"`
	CalendarID      *string                      `json:"calendar_id"`
	Description     *string                      `json:"description"`
	Location        *string                      `json:"location"`
	Timezone        *string                      `json:"timezone"`
	Busy            *bool                        `json:"busy"`
	Repeat          httpx.Patch[calendar.Repeat] `json:"repeat"`
	ReminderMinutes httpx.Patch[int64]           `json:"reminder_minutes"`
	PeopleIDs       *mailList                    `json:"people_ids"`
	// Of an update only.
	EventID         *string `json:"event_id"`
	ExpectedVersion *uint64 `json:"expected_version"`
	Occurrence      *string `json:"occurrence"`
}

func (a calendarEventArgs) input() (calendar.Input, error) {
	input := calendar.Input{Title: a.Title, Description: a.Description, Location: a.Location, Timezone: a.Timezone,
		Busy: a.Busy, Repeat: a.Repeat, ReminderMinutes: a.ReminderMinutes}
	var err error
	if input.CalendarID, err = optionalID(a.CalendarID); err != nil {
		return input, err
	}
	if a.PeopleIDs != nil {
		people, err := ids(*a.PeopleIDs)
		if err != nil {
			return input, err
		}
		input.PeopleIDs = &people
	}
	return input, calendarTimes(a.Start, a.End, &input)
}

func init() {
	register("list_calendars", noArgs(func(ctx context.Context, api *tokenapi.Authorized) (any, error) {
		return itemsOf(api.Calendars(ctx))
	}))
	register("list_calendar_events", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a struct {
			From string `json:"from"`
			To   string `json:"to"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		from, err := instant(a.From, "from")
		if err != nil {
			return nil, err
		}
		to, err := instant(a.To, "to")
		if err != nil {
			return nil, err
		}
		return itemsOf(api.CalendarEvents(ctx, from, to))
	})
	register("get_calendar_event", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a struct {
			EventID string `json:"event_id"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		eventID, err := id1(a.EventID)
		if err != nil {
			return nil, err
		}
		return one(api.CalendarEvent(ctx, eventID))
	})
	register("create_calendar_event", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a calendarEventArgs
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if a.Title == nil || a.Start == nil || a.End == nil || a.EventID != nil || a.ExpectedVersion != nil || a.Occurrence != nil {
			return nil, invalidParams("Invalid tool arguments")
		}
		input, err := a.input()
		if err != nil {
			return nil, err
		}
		return one(api.CreateCalendarEvent(ctx, input))
	})
	register("update_calendar_event", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a calendarEventArgs
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if a.EventID == nil || a.ExpectedVersion == nil {
			return nil, invalidParams("Invalid tool arguments")
		}
		eventID, err := id1(*a.EventID)
		if err != nil {
			return nil, err
		}
		input, err := a.input()
		if err != nil {
			return nil, err
		}
		return one(api.UpdateCalendarEvent(ctx, eventID, a.Occurrence, *a.ExpectedVersion, input))
	})
	register("delete_calendar_event", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a struct {
			EventID         string  `json:"event_id"`
			ExpectedVersion uint64  `json:"expected_version"`
			Occurrence      *string `json:"occurrence"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		eventID, err := id1(a.EventID)
		if err != nil {
			return nil, err
		}
		return deletedOr(api.DeleteCalendarEvent(ctx, eventID, a.Occurrence, a.ExpectedVersion))
	})
	register("respond_to_calendar_event", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a struct {
			EventID  string `json:"event_id"`
			Response string `json:"response"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		eventID, err := id1(a.EventID)
		if err != nil {
			return nil, err
		}
		return one(api.RespondCalendarEvent(ctx, eventID, a.Response))
	})
}
