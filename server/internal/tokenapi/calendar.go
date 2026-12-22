package tokenapi

// Calendar (`calendar:read`, `calendar:write`) as the token's creator uses it in the web app, through the same store,
// so the same calendars and events are visible. Tasks and bookings are left to their own scopes. Service-account tokens
// get no calendar.

import (
	"context"
	"errors"

	"github.com/coollabsio/orbit/server/internal/apitokens"
	"github.com/coollabsio/orbit/server/internal/calendar"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
)

func (a *Authorized) calendar(scope apitokens.Scope) (*calendar.Store, error) {
	if err := a.content(scope); err != nil {
		return nil, err
	}
	return calendar.NewStore(a.api.db), nil
}

func calendarErr(err error) error {
	var field *calendar.InvalidError
	var conflict *calendar.VersionConflictError
	switch {
	case errors.Is(err, calendar.ErrNotFound):
		return ErrNotAvailable
	case errors.Is(err, calendar.ErrForbidden):
		return &ForbiddenError{Message: "You cannot change this calendar or event"}
	case errors.As(err, &field):
		return invalid("The value of `" + field.Field + "` is invalid")
	case errors.As(err, &conflict):
		return &ConflictError{Message: "The version changed; read it again before retrying"}
	}
	return err
}

func (a *Authorized) Calendars(ctx context.Context) ([]calendar.Calendar, error) {
	store, err := a.calendar(apitokens.CalendarRead)
	if err != nil {
		return nil, err
	}
	list, err := store.Calendars(ctx, a.principal.WorkspaceID, a.principal.ActorID, timestamp.Now())
	return list.Items, calendarErr(err)
}

func (a *Authorized) CalendarEvents(ctx context.Context, from, to timestamp.Millis) ([]calendar.Event, error) {
	store, err := a.calendar(apitokens.CalendarRead)
	if err != nil {
		return nil, err
	}
	events, err := store.Events(ctx, a.principal.WorkspaceID, a.principal.ActorID, from, to)
	return events, calendarErr(err)
}

func (a *Authorized) CalendarEvent(ctx context.Context, eventID id.ID) (calendar.Event, error) {
	store, err := a.calendar(apitokens.CalendarRead)
	if err != nil {
		return calendar.Event{}, err
	}
	event, err := store.Event(ctx, a.principal.WorkspaceID, a.principal.ActorID, eventID)
	return event, calendarErr(err)
}

func (a *Authorized) CreateCalendarEvent(ctx context.Context, input calendar.Input) (calendar.Event, error) {
	store, err := a.calendar(apitokens.CalendarWrite)
	if err != nil {
		return calendar.Event{}, err
	}
	event, err := store.CreateEvent(ctx, a.principal.WorkspaceID, a.principal.ActorID, input, a.requestID, timestamp.Now())
	return event, calendarErr(err)
}

func (a *Authorized) UpdateCalendarEvent(ctx context.Context, eventID id.ID, occurrence *string, expected uint64,
	input calendar.Input) (calendar.Event, error) {
	store, err := a.calendar(apitokens.CalendarWrite)
	if err != nil {
		return calendar.Event{}, err
	}
	event, err := store.UpdateEvent(ctx, a.principal.WorkspaceID, a.principal.ActorID, eventID, occurrence, expected, input,
		a.requestID, timestamp.Now())
	return event, calendarErr(err)
}

func (a *Authorized) DeleteCalendarEvent(ctx context.Context, eventID id.ID, occurrence *string, expected uint64) error {
	store, err := a.calendar(apitokens.CalendarWrite)
	if err != nil {
		return err
	}
	return calendarErr(store.DeleteEvent(ctx, a.principal.WorkspaceID, a.principal.ActorID, eventID, occurrence, expected,
		a.requestID, timestamp.Now()))
}

func (a *Authorized) RespondCalendarEvent(ctx context.Context, eventID id.ID, response string) (calendar.Event, error) {
	store, err := a.calendar(apitokens.CalendarWrite)
	if err != nil {
		return calendar.Event{}, err
	}
	event, err := store.Respond(ctx, a.principal.WorkspaceID, a.principal.ActorID, eventID, response, a.requestID, timestamp.Now())
	return event, calendarErr(err)
}
