package mcp

// Booking tools (`mail:read`, `mail:write`): the pages and bookings of the connection's user.

import (
	"context"
	"encoding/json"

	"github.com/coollabsio/orbit/server/internal/mailstore"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
	"github.com/coollabsio/orbit/server/internal/tokenapi"
)

const (
	bookingSlotsDefault = 100
	bookingSlotsMax     = 500
)

type bookingPageArgs struct {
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

func (a bookingPageArgs) change() (mailstore.BookingPageChange, error) {
	addressID, err := optionalID(a.AddressID)
	return mailstore.BookingPageChange{AddressID: addressID, Title: a.Title, Description: a.Description,
		Location: a.Location, Timezone: a.Timezone, Hours: a.Hours, DurationMinutes: a.DurationMinutes,
		BufferMinutes: a.BufferMinutes, NoticeMinutes: a.NoticeMinutes, HorizonDays: a.HorizonDays, Active: a.Active}, err
}

func init() {
	register("list_booking_pages", noArgs(func(ctx context.Context, api *tokenapi.Authorized) (any, error) {
		return itemsOf(api.BookingPages(ctx))
	}))
	register("list_booking_slots", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a struct {
			PageID string  `json:"page_id"`
			From   *string `json:"from"`
			To     *string `json:"to"`
			Limit  *uint   `json:"limit"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		pageID, err := id1(a.PageID)
		if err != nil {
			return nil, err
		}
		var from, to *timestamp.Millis
		for _, bound := range []struct {
			raw   *string
			field string
			at    **timestamp.Millis
		}{{a.From, "from", &from}, {a.To, "to", &to}} {
			if bound.raw == nil {
				continue
			}
			at, err := instant(*bound.raw, bound.field)
			if err != nil {
				return nil, err
			}
			*bound.at = &at
		}
		most := bookingSlotsDefault
		if a.Limit != nil {
			if *a.Limit < 1 || *a.Limit > bookingSlotsMax {
				return nil, invalidParams("limit must be 1 to 500")
			}
			most = int(*a.Limit)
		}
		page, slots, err := api.BookingSlots(ctx, pageID)
		if err != nil {
			return nil, err
		}
		found, more := []timestamp.Millis{}, false
		for _, slot := range slots {
			if from != nil && slot < *from || to != nil && slot >= *to {
				continue
			}
			if len(found) == most {
				more = true
				break
			}
			found = append(found, slot)
		}
		return map[string]any{"items": found, "more": more, "duration_minutes": page.DurationMinutes,
			"timezone": page.Timezone}, nil
	})
	register("list_bookings", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a struct {
			Past bool `json:"past" default:""`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		return itemsOf(api.Bookings(ctx, a.Past))
	})
	register("create_booking_page", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a bookingPageArgs
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if a.Title == nil {
			return nil, invalidParams("Invalid tool arguments")
		}
		change, err := a.change()
		if err != nil {
			return nil, err
		}
		return one(api.CreateBookingPage(ctx, change))
	})
	register("update_booking_page", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var target struct {
			PageID string `json:"page_id"`
		}
		if err := decode(map[string]json.RawMessage{"page_id": args["page_id"]}, &target); err != nil {
			return nil, err
		}
		delete(args, "page_id")
		var a bookingPageArgs
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		pageID, err := id1(target.PageID)
		if err != nil {
			return nil, err
		}
		change, err := a.change()
		if err != nil {
			return nil, err
		}
		return one(api.UpdateBookingPage(ctx, pageID, change))
	})
	register("delete_booking_page", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a struct {
			PageID string `json:"page_id"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		pageID, err := id1(a.PageID)
		if err != nil {
			return nil, err
		}
		return deletedOr(api.DeleteBookingPage(ctx, pageID))
	})
	register("create_booking", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a struct {
			PageID        string `json:"page_id"`
			StartsAt      string `json:"starts_at"`
			GuestName     string `json:"guest_name"`
			GuestEmail    string `json:"guest_email"`
			GuestTimezone string `json:"guest_timezone" default:""`
			Note          string `json:"note" default:""`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		pageID, err := id1(a.PageID)
		if err != nil {
			return nil, err
		}
		startsAt, err := instant(a.StartsAt, "starts_at")
		if err != nil {
			return nil, err
		}
		return one(api.CreateBooking(ctx, pageID, mailstore.NewBooking{StartsAt: startsAt, Name: a.GuestName,
			Email: a.GuestEmail, Timezone: a.GuestTimezone, Note: a.Note}))
	})
	register("cancel_booking", func(ctx context.Context, api *tokenapi.Authorized, args map[string]json.RawMessage) (any, error) {
		var a struct {
			BookingID string `json:"booking_id"`
			Reason    string `json:"reason" default:""`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		bookingID, err := id1(a.BookingID)
		if err != nil {
			return nil, err
		}
		return one(api.CancelBooking(ctx, bookingID, a.Reason))
	})
}
