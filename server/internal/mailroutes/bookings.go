package mailroutes

// Booking pages (mailstore/booking.go): the caller's own pages and bookings, and the public routes a guest uses
// without an account. The public ones take the page's slug or the guest's token as the only credential, and answer
// mail_not_found while mail is off.

import (
	"errors"
	"net/netip"

	"github.com/coollabsio/orbit/server/internal/httpx"
	"github.com/coollabsio/orbit/server/internal/mailstore"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
)

func init() {
	const mail = "/api/v1/workspaces/{workspace_id}/mail"
	addRoutes(
		route{pattern: "GET " + mail + "/booking-pages", handler: (*handlers).listBookingPages},
		route{pattern: "POST " + mail + "/booking-pages", handler: (*handlers).createBookingPage},
		route{pattern: "PATCH " + mail + "/booking-pages/{page_id}", handler: (*handlers).updateBookingPage},
		route{pattern: "DELETE " + mail + "/booking-pages/{page_id}", handler: (*handlers).deleteBookingPage},
		route{pattern: "GET " + mail + "/bookings", handler: (*handlers).listBookings},
		route{pattern: "POST " + mail + "/bookings/{booking_id}/cancel", handler: (*handlers).cancelBooking},
		route{pattern: "GET /api/v1/book/{slug}", handler: (*handlers).getPublicBookingPage},
		route{pattern: "POST /api/v1/book/{slug}", handler: (*handlers).createPublicBooking},
		route{pattern: "GET /api/v1/booking/{token}", handler: (*handlers).getPublicBooking},
		route{pattern: "POST /api/v1/booking/{token}/cancel", handler: (*handlers).cancelPublicBooking},
	)
}

// bookingPageBody makes or changes a page: an absent field keeps its value, or gets its default on a new page.
type bookingPageBody struct {
	// 1 to 120 characters; required for a new page.
	Title           *string                   `json:"title"`
	AddressID       *string                   `json:"address_id"`
	Description     *string                   `json:"description"`
	Location        *string                   `json:"location"`
	Timezone        *string                   `json:"timezone"`
	Hours           *[]mailstore.BookingHours `json:"hours"`
	DurationMinutes *int64                    `json:"duration_minutes"`
	BufferMinutes   *int64                    `json:"buffer_minutes"`
	NoticeMinutes   *int64                    `json:"notice_minutes"`
	HorizonDays     *int64                    `json:"horizon_days"`
	Active          *bool                     `json:"active"`
}

func (b bookingPageBody) change() (mailstore.BookingPageChange, error) {
	addressID, err := optionalID(b.AddressID, "address_id")
	if err != nil {
		return mailstore.BookingPageChange{}, err
	}
	return mailstore.BookingPageChange{AddressID: addressID, Title: b.Title, Description: b.Description,
		Location: b.Location, Timezone: b.Timezone, Hours: b.Hours, DurationMinutes: b.DurationMinutes,
		BufferMinutes: b.BufferMinutes, NoticeMinutes: b.NoticeMinutes, HorizonDays: b.HorizonDays, Active: b.Active}, nil
}

type listBookingsQuery struct {
	// The bookings that are over or cancelled, instead of the ones to come.
	Past bool `json:"past" default:""`
}

type cancelBookingBody struct {
	// Up to 500 characters; the guest reads it in the mail.
	Reason string `json:"reason" default:""`
}

type createPublicBookingBody struct {
	// One of the page's slots.
	StartsAt timestamp.Millis `json:"starts_at"`
	// 1 to 80 characters, not a link.
	Name  string `json:"name"`
	Email string `json:"email"`
	// The guest's IANA time zone, for the times in the mail; default the page's.
	Timezone string `json:"timezone" default:""`
	// Up to 1,000 characters, for the host only.
	Note string `json:"note" default:""`
}

// listBookingPages: the caller's booking pages by title.
func (h *handlers) listBookingPages(c *httpx.Ctx) error {
	_, membership, err := h.composeMembership(c)
	if err != nil {
		return err
	}
	pages, err := h.Mail.ListBookingPages(c.Context(), membership)
	if err != nil {
		return problem(err)
	}
	return c.OK(pages)
}

// createBookingPage makes a booking page of the caller, on at once.
func (h *handlers) createBookingPage(c *httpx.Ctx) error {
	var body bookingPageBody
	if err := c.DecodeJSON(&body); err != nil {
		return err
	}
	call, membership, err := h.composeMembership(c)
	if err != nil {
		return err
	}
	change, err := body.change()
	if err != nil {
		return err
	}
	page, err := h.Mail.CreateBookingPage(c.Context(), membership, call.WorkspaceID, change, timestamp.Now())
	if err != nil {
		return problem(err)
	}
	return c.Created(page)
}

// bookingCall is the call, the caller's membership and the id of the path.
func (h *handlers) bookingCall(c *httpx.Ctx, name string) (*call, id.ID, id.ID, error) {
	call, membership, err := h.composeMembership(c)
	if err != nil {
		return nil, id.ID{}, id.ID{}, err
	}
	found, err := pathID(c, name)
	return call, membership, found, err
}

// updateBookingPage changes a booking page of the caller; absent fields keep their value.
func (h *handlers) updateBookingPage(c *httpx.Ctx) error {
	var body bookingPageBody
	if err := c.DecodeJSON(&body); err != nil {
		return err
	}
	call, membership, pageID, err := h.bookingCall(c, "page_id")
	if err != nil {
		return err
	}
	change, err := body.change()
	if err != nil {
		return err
	}
	page, err := h.Mail.UpdateBookingPage(c.Context(), membership, call.WorkspaceID, pageID, change, timestamp.Now())
	if err != nil {
		return problem(err)
	}
	return c.OK(page)
}

// deleteBookingPage deletes a booking page of the caller; its bookings stay.
func (h *handlers) deleteBookingPage(c *httpx.Ctx) error {
	_, membership, pageID, err := h.bookingCall(c, "page_id")
	if err != nil {
		return err
	}
	if err := h.Mail.DeleteBookingPage(c.Context(), membership, pageID); err != nil {
		return problem(err)
	}
	return c.NoContent()
}

// listBookings: the caller's bookings to come, the next first; or the past and cancelled ones. At most 100.
func (h *handlers) listBookings(c *httpx.Ctx) error {
	var query listBookingsQuery
	if err := c.DecodeQuery(&query); err != nil {
		return err
	}
	_, membership, err := h.composeMembership(c)
	if err != nil {
		return err
	}
	bookings, err := h.Mail.ListBookings(c.Context(), membership, query.Past, timestamp.Now())
	if err != nil {
		return problem(err)
	}
	return c.OK(bookings)
}

// cancelBooking cancels a booking of the caller and mails the guest.
func (h *handlers) cancelBooking(c *httpx.Ctx) error {
	var body cancelBookingBody
	if err := c.DecodeJSON(&body); err != nil {
		return err
	}
	call, membership, bookingID, err := h.bookingCall(c, "booking_id")
	if err != nil {
		return err
	}
	booking, err := h.Mail.CancelBooking(c.Context(), membership, call.WorkspaceID, bookingID, body.Reason,
		timestamp.Now())
	if err != nil {
		return problem(err)
	}
	return c.OK(booking)
}

// guest is the client address of a public booking request, once mail is on for the installation. The answer depends
// on who asks and on the moment: nothing may keep it.
func (h *handlers) guest(c *httpx.Ctx) (*netip.Addr, error) {
	c.W.Header().Set("Cache-Control", "private, no-store")
	enabled, err := h.Instance.MailEnabled(c.Context())
	if err != nil {
		return nil, problem(err)
	}
	if !enabled {
		return nil, problem(mailstore.ErrNotFound)
	}
	if ip := c.Info.ClientIP; ip.IsValid() {
		return &ip, nil
	}
	return nil, nil
}

func guestProblem(c *httpx.Ctx, err error) error {
	if errors.Is(err, mailstore.ErrRateLimited) {
		c.W.Header().Set("Retry-After", "60")
	}
	return problem(err)
}

// getPublicBookingPage: a booking page and its free times, for anyone with the link.
func (h *handlers) getPublicBookingPage(c *httpx.Ctx) error {
	client, err := h.guest(c)
	if err != nil {
		return err
	}
	page, err := h.Mail.PublicPage(c.Context(), c.Path("slug"), client, timestamp.Now())
	if err != nil {
		return guestProblem(c, err)
	}
	return c.OK(page)
}

// createPublicBooking books a time; the guest gets a mail with an invitation.
func (h *handlers) createPublicBooking(c *httpx.Ctx) error {
	var body createPublicBookingBody
	if err := c.DecodeJSON(&body); err != nil {
		return err
	}
	client, err := h.guest(c)
	if err != nil {
		return err
	}
	booking, err := h.Mail.BookPublic(c.Context(), c.Path("slug"), mailstore.NewBooking{StartsAt: body.StartsAt,
		Name: body.Name, Email: body.Email, Timezone: body.Timezone, Note: body.Note}, client, timestamp.Now())
	if err != nil {
		return guestProblem(c, err)
	}
	return c.Created(booking)
}

// getPublicBooking: a booking, for the guest who has the link from the mail.
func (h *handlers) getPublicBooking(c *httpx.Ctx) error {
	client, err := h.guest(c)
	if err != nil {
		return err
	}
	booking, err := h.Mail.GuestBooking(c.Context(), c.Path("token"), client, timestamp.Now())
	if err != nil {
		return guestProblem(c, err)
	}
	return c.OK(booking)
}

// cancelPublicBooking cancels a booking as its guest.
func (h *handlers) cancelPublicBooking(c *httpx.Ctx) error {
	var body cancelBookingBody
	if err := c.DecodeJSON(&body); err != nil {
		return err
	}
	client, err := h.guest(c)
	if err != nil {
		return err
	}
	booking, err := h.Mail.CancelGuestBooking(c.Context(), c.Path("token"), body.Reason, client, timestamp.Now())
	if err != nil {
		return guestProblem(c, err)
	}
	return c.OK(booking)
}
