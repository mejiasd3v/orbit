package mailsend

import (
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/coollabsio/orbit/server/internal/mailstore"
	"github.com/coollabsio/orbit/server/internal/platform/db"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
	"github.com/coollabsio/orbit/server/internal/testdb"
)

// A booking sends the guest an invitation, shows up unread in the host's inbox, and its cancellation by the link of the
// mail goes to the same thread.
func TestBookingMail(t *testing.T) {
	testdb.EachBackend(t, func(t *testing.T, database *db.Database) {
		f := newDeliverFixture(t, database)
		f.mail.WithPublicOrigin("https://orbit.test")
		title, location, none := "Intro <call>", "https://meet.test/a?b=1&c=2", int64(0)
		var hours []mailstore.BookingHours
		for day := 1; day <= 7; day++ {
			hours = append(hours, mailstore.BookingHours{Day: day, Start: "00:00", End: "23:00"})
		}
		page, err := f.mail.CreateBookingPage(f.ctx, f.membership, f.workspace, mailstore.BookingPageChange{Title: &title,
			Location: &location, Hours: &hours, NoticeMinutes: &none}, timestamp.Now())
		if err != nil {
			t.Fatal(err)
		}
		_, slots, err := f.mail.BookingSlots(f.ctx, f.membership, page.ID, timestamp.Now())
		if err != nil {
			t.Fatal(err)
		}
		slug := page.URL[strings.LastIndexByte(page.URL, '/')+1:]
		if _, err := f.mail.BookPublic(f.ctx, slug, mailstore.NewBooking{StartsAt: slots[40], Name: "Ada", Email: "ada@out.test",
			Timezone: "Europe/Madrid", Note: "secret note"}, nil, timestamp.Now()); err != nil {
			t.Fatal(err)
		}
		deliver := func() string {
			t.Helper()
			before := len(f.fake.recorded())
			f.run(id.MustParse(f.text("SELECT id FROM mail_outbound WHERE status = 'held'")), timestamp.Now().Int64())
			calls := f.fake.recorded()
			if len(calls) != before+1 || !slices.Equal(calls[before].recipients, []string{"ada@out.test"}) {
				t.Fatalf("calls %+v", calls)
			}
			return strings.ReplaceAll(strings.ReplaceAll(calls[before].raw, "=\r\n", ""), "=3D", "=")
		}
		inbox := func(messages int64) {
			t.Helper()
			if got := f.number("SELECT CAST(COUNT(*) AS BIGINT) FROM mail_threads WHERE folder = 'inbox' AND "+
				"message_count = $1", messages); got != 1 || f.number("SELECT CAST(COUNT(*) AS BIGINT) FROM mail_threads") != 1 {
				t.Errorf("no single inbox thread with %d messages", messages)
			}
			if f.number("SELECT CAST(COUNT(*) AS BIGINT) FROM mail_thread_user_state WHERE last_read_at IS NOT NULL") != 0 {
				t.Error("the thread is read")
			}
		}
		raw := deliver()
		for _, want := range []string{"Auto-Submitted: auto-generated", "text/calendar", "METHOD:REQUEST", "Intro &lt;call&gt;",
			"(Europe/Madrid)", "https://orbit.test/booking/"} {
			if !strings.Contains(raw, want) {
				t.Errorf("no %q in the confirmation:\n%s", want, raw)
			}
		}
		if strings.Contains(raw, "secret note") {
			t.Error("the guest's note is in the mail")
		}
		inbox(1)
		token := regexp.MustCompile(`https://orbit\.test/booking/([\w-]{43})`).FindStringSubmatch(raw)
		if token == nil {
			t.Fatal("no link to cancel")
		}
		if f.number("SELECT CAST(COUNT(*) AS BIGINT) FROM mail_messages WHERE body_text LIKE $1", "%"+token[1]+"%") != 0 {
			t.Error("the stored text holds the guest's token")
		}
		list, err := f.mail.ListBookings(f.ctx, f.membership, false, timestamp.Now())
		if err != nil || len(list) != 1 || list[0].ThreadID == nil || list[0].Note != "secret note" {
			t.Fatalf("bookings %+v %v", list, err)
		}

		got, err := f.mail.CancelGuestBooking(f.ctx, token[1], "Another time", nil, timestamp.Now())
		if err != nil || got.Status != "cancelled" || got.CanCancel || got.BookingPath == nil {
			t.Fatalf("cancel %+v %v", got, err)
		}
		if raw = deliver(); !strings.Contains(raw, "METHOD:CANCEL") || !strings.Contains(raw, "UID:"+list[0].ID.String()) ||
			!strings.Contains(raw, "In-Reply-To: ") {
			t.Errorf("cancellation:\n%s", raw)
		}
		inbox(2)
	})
}
