package mailstore

// Booking pages: the free times, one booking for a time, the limits, and who may see and change what.

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coollabsio/orbit/server/internal/calendar"
	"github.com/coollabsio/orbit/server/internal/hooks"
	"github.com/coollabsio/orbit/server/internal/platform/db"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
	"github.com/coollabsio/orbit/server/internal/testdb"
)

func bookingAt(text string) timestamp.Millis {
	at, err := time.Parse(time.RFC3339, text)
	if err != nil {
		panic(err)
	}
	return timestamp.Millis(at.UnixMilli())
}

func bookingTexts(starts []timestamp.Millis) string {
	list := make([]string, 0, len(starts))
	for _, start := range starts {
		list = append(list, start.Time().Format("02T15:04"))
	}
	return strings.Join(list, " ")
}

func TestBookingStarts(t *testing.T) {
	sunday := []BookingHours{{Day: 7, Start: "01:00", End: "04:00"}}
	for _, c := range []struct {
		name string
		page BookingPage
		now  string
		want string
	}{
		{"hours are local, an hour long meeting starts every 30 minutes and ends inside them",
			BookingPage{Timezone: "Europe/Madrid", Hours: []BookingHours{{Day: 2, Start: "09:00", End: "11:00"}},
				DurationMinutes: 60, HorizonDays: 6}, "2027-01-04T12:00:00Z", "05T08:00 05T08:30 05T09:00"},
		{"the notice hides the next hours",
			BookingPage{Timezone: "UTC", Hours: []BookingHours{{Day: 1, Start: "09:00", End: "11:00"}},
				DurationMinutes: 30, NoticeMinutes: 60, HorizonDays: 1}, "2027-01-04T09:00:00Z", "04T10:00 04T10:30"},
		{"windows that overlap give a time once",
			BookingPage{Timezone: "UTC", Hours: []BookingHours{{Day: 1, Start: "09:00", End: "10:00"},
				{Day: 1, Start: "09:30", End: "10:30"}}, DurationMinutes: 30, HorizonDays: 1}, "2027-01-04T00:00:00Z",
			"04T09:00 04T09:30 04T10:00"},
		// Madrid, 28 March 2027: 02:00 to 03:00 does not exist.
		{"spring clock change", BookingPage{Timezone: "Europe/Madrid", Hours: sunday, DurationMinutes: 30, HorizonDays: 1},
			"2027-03-27T12:00:00Z", "28T00:00 28T00:30 28T01:00 28T01:30"},
	} {
		if got := bookingTexts(c.page.starts(bookingAt(c.now))); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
	}
	page := BookingPage{DurationMinutes: 30, BufferMinutes: 15}
	booked := []bookedSpan{{start: bookingAt("2027-01-04T10:00:00Z").Int64(), end: bookingAt("2027-01-04T10:30:00Z").Int64()}}
	for start, want := range map[string]bool{"09:15": true, "09:16": false, "10:00": false, "10:44": false, "10:45": true} {
		if got := page.free(bookingAt("2027-01-04T"+start+":00Z"), booked); got != want {
			t.Errorf("free at %s: %v", start, got)
		}
	}
	// The buffer of a booked meeting holds for a page without one.
	page.BufferMinutes, booked[0].buffer = 0, 30*60_000
	if page.free(bookingAt("2027-01-04T10:45:00Z"), booked) || !page.free(bookingAt("2027-01-04T11:00:00Z"), booked) {
		t.Error("the buffer of the booked meeting does not count")
	}
	for name, want := range map[string]bool{"evil.test": true, "Win at www.evil.test": true, "J.R. Smith": false, "Ana Jr.": false} {
		if got := domainLike.MatchString(name); got != want {
			t.Errorf("%q reads as a link: %v", name, got)
		}
	}
}

func TestBookings(t *testing.T) {
	testdb.EachBackend(t, func(t *testing.T, database *db.Database) {
		f, ctx := newSendFixture(t, database), context.Background()
		f.store.WithPublicOrigin("https://orbit.test")
		now := bookingAt("2027-01-04T08:00:00Z") // a Monday
		title, none := "Intro call", int64(0)
		create := func(change BookingPageChange) *BookingPage {
			t.Helper()
			page, err := f.store.CreateBookingPage(ctx, f.ann, f.workspace, change, now)
			if err != nil {
				t.Fatal(err)
			}
			return page
		}
		page := create(BookingPageChange{Title: &title, NoticeMinutes: &none})
		other := create(BookingPageChange{Title: &title, NoticeMinutes: &none})
		slug := strings.TrimPrefix(page.URL, "https://orbit.test/book/")
		if !strings.HasPrefix(slug, "intro-call-") || page.Address != "team@one.test" || page.DurationMinutes != 30 ||
			len(page.Hours) != 5 || page.URL == other.URL {
			t.Fatalf("page %+v", page)
		}

		// Two guests ask for the same time on two pages of the host at once: one gets it.
		nine, ten := bookingAt("2027-01-04T09:00:00Z"), bookingAt("2027-01-04T10:00:00Z")
		var wait sync.WaitGroup
		results := make([]error, 8)
		for i := range results {
			wait.Go(func() {
				target := page
				if i%2 == 1 {
					target = other
				}
				_, results[i] = f.store.CreateBooking(ctx, f.ann, target.ID,
					NewBooking{StartsAt: nine, Name: "Guest", Email: "guest@out.test"}, now)
			})
		}
		wait.Wait()
		won := 0
		for _, err := range results {
			if err == nil {
				won++
			} else if !errors.Is(err, Conflict("slot_taken")) {
				t.Errorf("a taken time: %v", err)
			}
		}
		if won != 1 || f.number("SELECT CAST(COUNT(*) AS BIGINT) FROM mail_bookings") != 1 || f.sendJobs() != 1 {
			t.Fatalf("%d of 8 bookings of one time, %d jobs", won, f.sendJobs())
		}
		// Its bounces count, unlike those of a vacation reply, and nothing keeps a link to cancel before it is sent.
		if f.number("SELECT CAST(COUNT(*) AS BIGINT) FROM mail_outbound WHERE automatic = 0 AND auto_reply NOT LIKE '%/booking/%'") != 1 ||
			f.number("SELECT CAST(COUNT(*) AS BIGINT) FROM mail_bookings WHERE token_sha256 IS NULL") != 1 {
			t.Error("the waiting confirmation")
		}
		// The host's meeting on a page with a buffer keeps it from their other page.
		f.exec("UPDATE mail_booking_pages SET buffer_minutes = 30")
		f.exec("UPDATE mail_booking_pages SET buffer_minutes = 0 WHERE id <> (SELECT page_id FROM mail_bookings)")
		for _, target := range []*BookingPage{page, other} {
			if _, slots, err := f.store.BookingSlots(ctx, f.ann, target.ID, now); err != nil || slices.Contains(slots, nine+1_800_000) ||
				!slices.Contains(slots, ten) {
				t.Errorf("free times next to a buffer: %v %v", bookingTexts(slots[:min(3, len(slots))]), err)
			}
		}
		f.exec("UPDATE mail_booking_pages SET buffer_minutes = 0")
		public, err := f.store.PublicPage(ctx, slug, nil, now)
		if err != nil || slices.Contains(public.Slots, nine) || !slices.Contains(public.Slots, ten) {
			t.Fatalf("free times after the booking: %v %v", bookingTexts(public.Slots[:3]), err)
		}

		refused := func(name string, want error, input NewBooking) {
			t.Helper()
			if _, err := f.store.BookPublic(ctx, slug, input, itAddr("192.0.2."+name[:1]), now); !errors.Is(err, want) {
				t.Errorf("%s: %v, want %v", name[2:], err, want)
			}
		}
		refused("1 not on the grid", Conflict("slot_taken"), NewBooking{StartsAt: ten + 60_000, Name: "G", Email: "g@out.test"})
		refused("2 in the past", Conflict("slot_taken"), NewBooking{StartsAt: nine - 86_400_000, Name: "G", Email: "g@out.test"})
		refused("3 a link as the name", Invalid("name"), NewBooking{StartsAt: ten, Name: "Win https://x.test", Email: "g@out.test"})
		refused("4 bad address", Invalid("email"), NewBooking{StartsAt: ten, Name: "G", Email: "nope"})
		refused("5 bad zone", Invalid("timezone"), NewBooking{StartsAt: ten, Name: "G", Email: "g@out.test", Timezone: "Mars"})

		// One address has at most bookingGuestMax bookings to come.
		for i := range bookingGuestMax - 1 {
			if _, err := f.store.CreateBooking(ctx, f.ann, page.ID, NewBooking{Name: "Guest", Email: "Guest@OUT.test",
				StartsAt: ten + timestamp.Millis(i*1_800_000)}, now); err != nil {
				t.Fatal(err)
			}
		}
		three := bookingAt("2027-01-04T15:00:00Z")
		refused("6 too many for one guest", Conflict("booking_limit"), NewBooking{StartsAt: three, Name: "G", Email: "guest@out.test"})

		// The host's bookings, and nobody else's.
		list, err := f.store.ListBookings(ctx, f.ann, false, now)
		if err != nil || len(list) != bookingGuestMax || list[0].StartsAt != nine {
			t.Fatalf("bookings to come %+v %v", list, err)
		}
		if bobs, err := f.store.ListBookings(ctx, f.bob, false, now); err != nil || len(bobs) != 0 {
			t.Errorf("another member's bookings: %v %v", bobs, err)
		}
		if _, err := f.store.CancelBooking(ctx, f.bob, f.workspace, list[0].ID, "", now); !errors.Is(err, ErrNotFound) {
			t.Errorf("another member cancels: %v", err)
		}
		if _, err := f.store.UpdateBookingPage(ctx, f.bob, f.workspace, page.ID, BookingPageChange{}, now); !errors.Is(err, ErrNotFound) {
			t.Errorf("another member changes the page: %v", err)
		}
		if _, err := f.store.CreateBookingPage(ctx, f.bob, f.workspace, BookingPageChange{Title: &title,
			AddressID: &f.teamAddress}, now); !errors.Is(err, Invalid("address_id")) {
			t.Errorf("a page on an address the member cannot send as: %v", err)
		}

		// A cancelled time is free again; cancelling twice sends one mail.
		jobs := f.sendJobs()
		// Its confirmation was released and waits for a retry: that must not come after the cancellation.
		recipient, confirmation := id.New(), id.MustParse(f.text("SELECT outbound_id FROM mail_bookings WHERE id = $1", list[0].ID))
		f.exec("UPDATE mail_outbound SET status = 'released' WHERE id = $1", confirmation)
		f.exec("INSERT INTO mail_outbound_recipients (id, outbound_id, workspace_id, membership_id, address, kind, status, "+
			"next_attempt_at, released_at, created_at, updated_at) VALUES ($1, $2, $3, $4, 'guest@out.test', 'to', 'deferred', $5, $5, $5, $5)",
			recipient, confirmation, f.workspace, f.ann, now)
		for range 2 {
			if got, err := f.store.CancelBooking(ctx, f.ann, f.workspace, list[0].ID, "Sick", now); err != nil ||
				got.Status != "cancelled" || *got.CancelledBy != "host" {
				t.Fatalf("cancel %+v %v", got, err)
			}
		}
		if f.sendJobs() != jobs+1 {
			t.Errorf("%d mails for a cancellation", f.sendJobs()-jobs)
		}
		if claim, err := f.store.ClaimRecipients(ctx, confirmation, id.New(), now); err != nil || claim.Kind != ClaimNotReleased {
			t.Errorf("a retry after the cancellation: %+v %v", claim, err)
		}
		if got := f.text("SELECT o.status || ' ' || r.status FROM mail_outbound o JOIN mail_outbound_recipients r "+
			"ON r.outbound_id = o.id WHERE o.id = $1", confirmation); got != "done cancelled" {
			t.Errorf("the confirmation after the cancellation: %s", got)
		}
		f.exec("UPDATE mail_outbound_recipients SET status = 'bounced' WHERE id = $1", recipient)
		if _, err := f.store.RetryRecipient(ctx, f.workspace, f.ann, confirmation, recipient, "request", now); !errors.Is(err, Conflict("recipient_not_failed")) {
			t.Errorf("a retry by hand after the cancellation: %v", err)
		}
		if _, slots, err := f.store.BookingSlots(ctx, f.ann, other.ID, now); err != nil || slots[0] != nine {
			t.Errorf("the cancelled time is not free: %v", err)
		}
		if _, err := f.store.CancelBooking(ctx, f.ann, f.workspace, list[1].ID, "", ten); !errors.Is(err, Conflict("booking_started")) {
			t.Errorf("cancel at the start: %v", err)
		}

		// A busy event of the host takes the time as well.
		events := calendar.NewStore(database)
		title = "Dentist"
		var hostID id.ID
		if err := database.Pool().QueryRowContext(ctx, "SELECT user_id FROM memberships WHERE id = $1", f.ann).Scan(&hostID); err != nil {
			t.Fatal(err)
		}
		end := three + 900_000
		if _, err := events.CreateEvent(ctx, f.workspace, hostID, calendar.Input{Title: &title, StartsAt: &three, EndsAt: &end}, "request", now); err != nil {
			t.Fatal(err)
		}
		refused("0 during an event", Conflict("slot_taken"), NewBooking{StartsAt: three, Name: "G", Email: "new@out.test"})

		// A workspace that cannot send shows no times and takes no bookings; the guest does not learn why.
		f.exec("UPDATE mail_dkim_keys SET status = 'retired'")
		if public, err := f.store.PublicPage(ctx, slug, nil, now); err != nil || len(public.Slots) != 0 {
			t.Errorf("free times without a key: %v", err)
		}
		refused("7 cannot send", Conflict("booking_unavailable"), NewBooking{StartsAt: three, Name: "G", Email: "new@out.test"})
		f.exec("UPDATE mail_dkim_keys SET status = 'active'")
		f.exec("DELETE FROM mailbox_members WHERE membership_id = $1", f.ann)
		if public, err := f.store.PublicPage(ctx, slug, nil, now); err != nil || len(public.Slots) != 0 {
			t.Errorf("free times of a host who left the mailbox: %v", err)
		}
		refused("6 the host left the mailbox", Conflict("booking_unavailable"), NewBooking{StartsAt: three, Name: "G", Email: "new@out.test"})
		f.exec("INSERT INTO mailbox_members (mailbox_id, membership_id, created_at) VALUES ($1, $2, 1)", f.team, f.ann)
		readOnly := hooks.WorkspaceReadOnly
		hooks.WorkspaceReadOnly = func(context.Context, id.ID) (bool, error) { return true, nil }
		refused("9 read-only workspace", Conflict("booking_unavailable"), NewBooking{StartsAt: three, Name: "G", Email: "new@out.test"})
		hooks.WorkspaceReadOnly = readOnly
		f.exec("UPDATE workspaces SET deleted_at = 1 WHERE id = $1", f.workspace)
		if _, err := f.store.PublicPage(ctx, slug, nil, now); !errors.Is(err, ErrNotFound) {
			t.Errorf("a page of a workspace in the trash: %v", err)
		}
		f.exec("UPDATE workspaces SET deleted_at = NULL WHERE id = $1", f.workspace)
		off := false
		if _, err := f.store.UpdateBookingPage(ctx, f.ann, f.workspace, page.ID, BookingPageChange{Active: &off}, now); err != nil {
			t.Fatal(err)
		}
		refused("8 page off", ErrNotFound, NewBooking{StartsAt: three, Name: "G", Email: "new@out.test"})

		// The page goes, its bookings stay.
		if err := f.store.DeleteBookingPage(ctx, f.ann, page.ID); err != nil {
			t.Fatal(err)
		}
		if list, err := f.store.ListBookings(ctx, f.ann, false, now); err != nil || len(list) != bookingGuestMax-1 {
			t.Errorf("bookings after the page is deleted: %d %v", len(list), err)
		}
		if err := f.store.DeleteBookingPage(ctx, f.ann, id.New()); !errors.Is(err, ErrNotFound) {
			t.Errorf("delete an unknown page: %v", err)
		}
	})
}

func TestBookingRateLimit(t *testing.T) {
	testdb.EachBackend(t, func(t *testing.T, database *db.Database) {
		f, ctx, now := newSendFixture(t, database), context.Background(), timestamp.Now()
		for i := range BookingWriteMinuteLimit + 1 {
			_, err := f.store.BookPublic(ctx, "unknown", NewBooking{}, itAddr("192.0.2.9"), now)
			if want := i == BookingWriteMinuteLimit; errors.Is(err, ErrRateLimited) != want {
				t.Fatalf("request %d: %v", i, err)
			}
		}
	})
}
