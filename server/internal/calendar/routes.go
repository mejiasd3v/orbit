package calendar

import (
	"errors"
	"net/http"

	"github.com/coollabsio/orbit/server/internal/httpx"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
	"github.com/coollabsio/orbit/server/internal/session"
)

type routes struct {
	auth  *session.Authenticator
	store *Store
}

// Register adds the calendar routes.
func Register(r *httpx.Router, auth *session.Authenticator, store *Store) {
	h := &routes{auth: auth, store: store}
	const base = "/api/v1/workspaces/{workspace_id}"
	r.Handle("GET "+base+"/calendar", h.readRange)
	r.Handle("GET "+base+"/calendars", h.list)
	r.Handle("POST "+base+"/calendars", h.create)
	r.Handle("PATCH "+base+"/calendars/{calendar_id}", h.update)
	r.Handle("DELETE "+base+"/calendars/{calendar_id}", h.delete)
	r.Handle("POST "+base+"/calendar-events", h.createEvent)
	r.Handle("GET "+base+"/calendar-events/{event_id}", h.event)
	r.Handle("PATCH "+base+"/calendar-events/{event_id}", h.updateEvent)
	r.Handle("DELETE "+base+"/calendar-events/{event_id}", h.deleteEvent)
	r.Handle("POST "+base+"/calendar-events/{event_id}/response", h.respond)
}

type rangeQuery struct {
	// RFC 3339 times; at most 100 days apart.
	From string `json:"from"`
	To   string `json:"to"`
}

type createCalendarBody struct {
	// 1 to 80 characters.
	Name string `json:"name"`
	// #rrggbb.
	Color string `json:"color"`
}

type updateCalendarBody struct {
	Name  *string `json:"name"`
	Color *string `json:"color"`
}

// createEventBody: an absent field keeps its value, or gets its default on a new event.
type createEventBody struct {
	CalendarID      *id.ID              `json:"calendar_id"`
	Title           string              `json:"title"`
	Description     *string             `json:"description"`
	Location        *string             `json:"location"`
	AllDay          *bool               `json:"all_day"`
	StartsAt        timestamp.Millis    `json:"starts_at"`
	EndsAt          timestamp.Millis    `json:"ends_at"`
	Timezone        *string             `json:"timezone"`
	Busy            *bool               `json:"busy"`
	Repeat          httpx.Patch[Repeat] `json:"repeat"`
	ReminderMinutes httpx.Patch[int64]  `json:"reminder_minutes"`
	PeopleIDs       *[]id.ID            `json:"people_ids"`
}

type updateEventBody struct {
	ExpectedVersion uint64 `json:"expected_version"`
	// Only this occurrence (its day, from the calendar) of an event that repeats.
	Occurrence      *string             `json:"occurrence"`
	CalendarID      *id.ID              `json:"calendar_id"`
	Title           *string             `json:"title"`
	Description     *string             `json:"description"`
	Location        *string             `json:"location"`
	AllDay          *bool               `json:"all_day"`
	StartsAt        *timestamp.Millis   `json:"starts_at"`
	EndsAt          *timestamp.Millis   `json:"ends_at"`
	Timezone        *string             `json:"timezone"`
	Busy            *bool               `json:"busy"`
	Repeat          httpx.Patch[Repeat] `json:"repeat"`
	ReminderMinutes httpx.Patch[int64]  `json:"reminder_minutes"`
	PeopleIDs       *[]id.ID            `json:"people_ids"`
}

type deleteEventQuery struct {
	ExpectedVersion uint64  `json:"expected_version"`
	Occurrence      *string `json:"occurrence"`
}

type respondBody struct {
	// accepted or declined.
	Response string `json:"response"`
}

// scope is the workspace of the path and the signed-in user.
func (h *routes) scope(c *httpx.Ctx) (workspaceID, actorID id.ID, err error) {
	sess, err := h.auth.Require(c)
	if err != nil {
		return id.ID{}, id.ID{}, err
	}
	workspaceID, err = httpx.ParseID(c.Path("workspace_id"), notFound())
	return workspaceID, sess.User.ID, err
}

// target is scope and an id of the path.
func (h *routes) target(c *httpx.Ctx, name string) (workspaceID, actorID, targetID id.ID, err error) {
	if workspaceID, actorID, err = h.scope(c); err != nil {
		return
	}
	targetID, err = httpx.ParseID(c.Path(name), notFound())
	return
}

func (h *routes) readRange(c *httpx.Ctx) error {
	var query rangeQuery
	if err := c.DecodeQuery(&query); err != nil {
		return err
	}
	workspaceID, actorID, err := h.scope(c)
	if err != nil {
		return err
	}
	var from, to timestamp.Millis
	if err := from.UnmarshalJSON([]byte(`"` + query.From + `"`)); err != nil {
		return httpx.Validation("from")
	}
	if err := to.UnmarshalJSON([]byte(`"` + query.To + `"`)); err != nil {
		return httpx.Validation("to")
	}
	found, err := h.store.Range(c.Context(), workspaceID, actorID, from, to)
	if err != nil {
		return problem(err)
	}
	return c.OK(found)
}

func (h *routes) list(c *httpx.Ctx) error {
	workspaceID, actorID, err := h.scope(c)
	if err != nil {
		return err
	}
	list, err := h.store.Calendars(c.Context(), workspaceID, actorID, timestamp.Now())
	if err != nil {
		return problem(err)
	}
	return c.OK(list)
}

func (h *routes) create(c *httpx.Ctx) error {
	var body createCalendarBody
	if err := c.DecodeJSON(&body); err != nil {
		return err
	}
	workspaceID, actorID, err := h.scope(c)
	if err != nil {
		return err
	}
	created, err := h.store.CreateCalendar(c.Context(), workspaceID, actorID, body.Name, body.Color, c.RequestID(), timestamp.Now())
	if err != nil {
		return problem(err)
	}
	return c.Created(created)
}

func (h *routes) update(c *httpx.Ctx) error {
	var body updateCalendarBody
	if err := c.DecodeJSON(&body); err != nil {
		return err
	}
	workspaceID, actorID, calendarID, err := h.target(c, "calendar_id")
	if err != nil {
		return err
	}
	updated, err := h.store.UpdateCalendar(c.Context(), workspaceID, actorID, calendarID, body.Name, body.Color, c.RequestID(),
		timestamp.Now())
	if err != nil {
		return problem(err)
	}
	return c.OK(updated)
}

func (h *routes) delete(c *httpx.Ctx) error {
	workspaceID, actorID, calendarID, err := h.target(c, "calendar_id")
	if err != nil {
		return err
	}
	if err := h.store.DeleteCalendar(c.Context(), workspaceID, actorID, calendarID, c.RequestID(), timestamp.Now()); err != nil {
		return problem(err)
	}
	return c.NoContent()
}

func (h *routes) createEvent(c *httpx.Ctx) error {
	var body createEventBody
	if err := c.DecodeJSON(&body); err != nil {
		return err
	}
	workspaceID, actorID, err := h.scope(c)
	if err != nil {
		return err
	}
	created, err := h.store.CreateEvent(c.Context(), workspaceID, actorID, Input{CalendarID: body.CalendarID, Title: &body.Title,
		Description: body.Description, Location: body.Location, AllDay: body.AllDay, StartsAt: &body.StartsAt,
		EndsAt: &body.EndsAt, Timezone: body.Timezone, Busy: body.Busy, Repeat: body.Repeat,
		ReminderMinutes: body.ReminderMinutes, PeopleIDs: body.PeopleIDs}, c.RequestID(), timestamp.Now())
	if err != nil {
		return problem(err)
	}
	return c.Created(created)
}

func (h *routes) event(c *httpx.Ctx) error {
	workspaceID, actorID, eventID, err := h.target(c, "event_id")
	if err != nil {
		return err
	}
	found, err := h.store.Event(c.Context(), workspaceID, actorID, eventID)
	if err != nil {
		return problem(err)
	}
	return c.OK(found)
}

func (h *routes) updateEvent(c *httpx.Ctx) error {
	var body updateEventBody
	if err := c.DecodeJSON(&body); err != nil {
		return err
	}
	workspaceID, actorID, eventID, err := h.target(c, "event_id")
	if err != nil {
		return err
	}
	updated, err := h.store.UpdateEvent(c.Context(), workspaceID, actorID, eventID, body.Occurrence, body.ExpectedVersion,
		Input{CalendarID: body.CalendarID, Title: body.Title, Description: body.Description, Location: body.Location,
			AllDay: body.AllDay, StartsAt: body.StartsAt, EndsAt: body.EndsAt, Timezone: body.Timezone, Busy: body.Busy,
			Repeat: body.Repeat, ReminderMinutes: body.ReminderMinutes, PeopleIDs: body.PeopleIDs}, c.RequestID(), timestamp.Now())
	if err != nil {
		return problem(err)
	}
	return c.OK(updated)
}

func (h *routes) deleteEvent(c *httpx.Ctx) error {
	var query deleteEventQuery
	if err := c.DecodeQuery(&query); err != nil {
		return err
	}
	workspaceID, actorID, eventID, err := h.target(c, "event_id")
	if err != nil {
		return err
	}
	if err := h.store.DeleteEvent(c.Context(), workspaceID, actorID, eventID, query.Occurrence, query.ExpectedVersion,
		c.RequestID(), timestamp.Now()); err != nil {
		return problem(err)
	}
	return c.NoContent()
}

func (h *routes) respond(c *httpx.Ctx) error {
	var body respondBody
	if err := c.DecodeJSON(&body); err != nil {
		return err
	}
	workspaceID, actorID, eventID, err := h.target(c, "event_id")
	if err != nil {
		return err
	}
	answered, err := h.store.Respond(c.Context(), workspaceID, actorID, eventID, body.Response, c.RequestID(), timestamp.Now())
	if err != nil {
		return problem(err)
	}
	return c.OK(answered)
}

func notFound() *httpx.Error {
	return httpx.NewError(http.StatusNotFound, "calendar_not_found", "Not found", "This calendar or event is not available.")
}

func problem(err error) error {
	var field *InvalidError
	var conflict *VersionConflictError
	switch {
	case errors.Is(err, ErrNotFound):
		return notFound()
	case errors.Is(err, ErrForbidden):
		return httpx.NewError(http.StatusForbidden, "calendar_forbidden", "Action forbidden",
			"You cannot change this calendar or event.")
	case errors.Is(err, ErrLimit):
		return httpx.NewError(http.StatusConflict, "calendar_limit", "Conflict", "A workspace can have up to 100 shared calendars.")
	case errors.As(err, &field):
		return httpx.Validation(field.Field)
	case errors.As(err, &conflict):
		return httpx.VersionConflict(conflict.Current)
	}
	return err
}
