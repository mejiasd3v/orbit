package mailstore

// Booking pages: a member shares {origin}/book/{slug}, and a guest without an account picks a free time.
//
// Free times. A page has weekly hours in its own time zone. A time is free when it is inside the hours, after the
// notice and before the horizon, and no confirmed booking of the host (on any of their pages in the workspace) and no
// busy event of their Orbit calendar is within the buffer. Events in calendars outside Orbit are not seen.
//
// Mail. The booking, its confirmation and the job that sends it are written in one transaction. The confirmation is an
// outbound without a draft, like a vacation reply (auto_reply JSON), with a calendar invitation. It
// goes through the host's domain, route, limits and suppression list. Its thread is filed in the host's inbox as
// unread, and the guest's answers arrive in it. A cancellation goes to the same thread.
//
// Abuse. Anyone can open a page and enter any address, so the confirmation holds no free text of the guest except
// their name, which cannot be a link. The note is only for the host (the bookings list, MCP). Requests are limited for
// each client address and each page, and a guest address has at most bookingGuestMax bookings to come with a host.

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base32"
	"encoding/json"
	"errors"
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/coollabsio/orbit/server/internal/calendar"
	"github.com/coollabsio/orbit/server/internal/hooks"
	"github.com/coollabsio/orbit/server/internal/httpx"
	"github.com/coollabsio/orbit/server/internal/mail"
	"github.com/coollabsio/orbit/server/internal/platform/db"
	"github.com/coollabsio/orbit/server/internal/platform/id"
	"github.com/coollabsio/orbit/server/internal/platform/jsonx"
	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
)

const (
	bookingTitleMaxChars       = 120
	bookingDescriptionMaxChars = 2000
	bookingLocationMaxChars    = 500
	bookingNameMaxChars        = 80
	bookingNoteMaxChars        = 1000
	bookingReasonMaxChars      = 500
	bookingHoursMax            = 28
	bookingPagesMax            = 50
	// Times start at most this far apart: a 60 minute meeting can start at 9:00 or at 9:30.
	bookingStepMaxMinutes = 30
	// bookingGuestMax is the bookings to come that one guest address may have with one host.
	bookingGuestMax = 5
	// BookingListMax is the most bookings a list returns.
	BookingListMax = 100
	// BookingReadMinuteLimit and BookingWriteMinuteLimit are the public requests of one client address in a minute.
	BookingReadMinuteLimit  int64 = 60
	BookingWriteMinuteLimit int64 = 10
	// BookingPageDayLimit is the bookings of one page in a day.
	BookingPageDayLimit int64 = 100
)

// BookingHours is one window of the weekly hours, in the page's time zone.
type BookingHours struct {
	// 1 (Monday) to 7 (Sunday).
	Day int `json:"day"`
	// HH:MM, 24 hours.
	Start string `json:"start"`
	End   string `json:"end"`
}

// BookingPage is a booking page as its host sees it.
type BookingPage struct {
	ID        id.ID `json:"id"`
	AddressID id.ID `json:"address_id"`
	// The address the confirmations go from, and its sender name (the host's name on the page).
	Address  string `json:"address"`
	HostName string `json:"host_name"`
	URL      string `json:"url"`
	Title    string `json:"title"`
	// Plain text, shown on the page.
	Description string `json:"description"`
	// Plain text or a link, shown to the guest once the time is booked.
	Location        string           `json:"location"`
	Timezone        string           `json:"timezone"`
	Hours           []BookingHours   `json:"hours"`
	DurationMinutes int64            `json:"duration_minutes"`
	BufferMinutes   int64            `json:"buffer_minutes"`
	NoticeMinutes   int64            `json:"notice_minutes"`
	HorizonDays     int64            `json:"horizon_days"`
	Active          bool             `json:"active"`
	CreatedAt       timestamp.Millis `json:"created_at"`
	UpdatedAt       timestamp.Millis `json:"updated_at"`

	workspaceID, membershipID, mailboxID, domainID id.ID
}

// BookingPageChange is the fields to set; nil keeps the value, or the default for a new page.
type BookingPageChange struct {
	// Default: the first address the member can send as.
	AddressID *id.ID
	// Required for a new page.
	Title       *string
	Description *string
	Location    *string
	// Default: the member's own time zone, else UTC.
	Timezone *string
	// Default: Monday to Friday, 09:00 to 17:00.
	Hours *[]BookingHours
	// Default: 30.
	DurationMinutes *int64
	// Default: 0.
	BufferMinutes *int64
	// Default: 240.
	NoticeMinutes *int64
	// Default: 30.
	HorizonDays *int64
	// Default: true.
	Active *bool
}

// Booking is a booked time as its host sees it.
type Booking struct {
	ID id.ID `json:"id"`
	// null once the page is deleted.
	PageID        *id.ID           `json:"page_id"`
	Title         string           `json:"title"`
	Location      string           `json:"location"`
	StartsAt      timestamp.Millis `json:"starts_at"`
	EndsAt        timestamp.Millis `json:"ends_at"`
	GuestName     string           `json:"guest_name"`
	GuestEmail    string           `json:"guest_email"`
	GuestTimezone string           `json:"guest_timezone"`
	// What the guest wrote: untrusted text.
	Note string `json:"note"`
	// confirmed or cancelled.
	Status string `json:"status"`
	// host or guest, for a cancelled booking.
	CancelledBy  *string `json:"cancelled_by"`
	CancelReason string  `json:"cancel_reason"`
	// The mail thread of the confirmation; null until it is sent.
	ThreadID  *id.ID           `json:"thread_id"`
	CreatedAt timestamp.Millis `json:"created_at"`
}

// NewBooking is what a guest (or the host for them) sends.
type NewBooking struct {
	StartsAt timestamp.Millis
	Name     string
	Email    string
	// Default: the page's.
	Timezone string
	Note     string
}

// PublicBookingPage is what anyone with the link sees.
type PublicBookingPage struct {
	Title           string `json:"title"`
	Description     string `json:"description"`
	HostName        string `json:"host_name"`
	Timezone        string `json:"timezone"`
	DurationMinutes int64  `json:"duration_minutes"`
	// The start of every free time, oldest first.
	Slots []timestamp.Millis `json:"slots"`
}

// PublicBooking is a booking as its guest sees it.
type PublicBooking struct {
	Title    string           `json:"title"`
	HostName string           `json:"host_name"`
	Location string           `json:"location"`
	StartsAt timestamp.Millis `json:"starts_at"`
	EndsAt   timestamp.Millis `json:"ends_at"`
	Timezone string           `json:"timezone"`
	// confirmed or cancelled.
	Status string `json:"status"`
	// The guest can still cancel it.
	CanCancel bool `json:"can_cancel"`
	// The path of the page to book another time; null when it is off or deleted.
	BookingPath *string `json:"booking_path"`
}

// bookingMail is the calendar part of a booking's mail (autoReply.Booking).
type bookingMail struct {
	Method     mail.CalendarMethod `json:"method"`
	BookingID  string              `json:"booking_id"`
	Title      string              `json:"title"`
	Location   string              `json:"location"`
	StartsAt   int64               `json:"starts_at"`
	EndsAt     int64               `json:"ends_at"`
	GuestName  string              `json:"guest_name"`
	GuestEmail string              `json:"guest_email"`
}

func (b *bookingMail) event(host mail.ComposedAddress, now timestamp.Millis) *mail.CalendarEvent {
	return &mail.CalendarEvent{Method: b.Method, UID: b.BookingID + "@orbit", Summary: b.Title, Location: b.Location,
		Start: time.UnixMilli(b.StartsAt), End: time.UnixMilli(b.EndsAt), Stamp: now.Time(), Organizer: host,
		Guest: mail.ComposedAddress{Name: b.GuestName, Address: b.GuestEmail}}
}

// ---- Input ----

// domainLike is text such as evil.test, which mail clients show as a link ("J.R. Smith" is none).
var domainLike = regexp.MustCompile(`[\pL\pN]\.\pL{2}`)

// bookingText is text without control characters (line breaks stay with multiline), trimmed; false over max characters.
func bookingText(text string, maxChars int, multiline bool) (string, bool) {
	text = strings.TrimSpace(strings.Map(func(r rune) rune {
		if multiline && r == '\n' || !unicode.IsControl(r) {
			return r
		}
		return -1
	}, text))
	return text, utf8.RuneCountInString(text) <= maxChars
}

// clockMinutes reads HH:MM as minutes after midnight.
func clockMinutes(text string) (int, bool) {
	at, err := time.Parse("15:04", text)
	if err != nil || len(text) != 5 {
		return 0, false
	}
	return at.Hour()*60 + at.Minute(), true
}

func checkHours(hours []BookingHours) error {
	if len(hours) == 0 || len(hours) > bookingHoursMax {
		return Invalid("hours")
	}
	for _, window := range hours {
		start, okStart := clockMinutes(window.Start)
		end, okEnd := clockMinutes(window.End)
		if window.Day < 1 || window.Day > 7 || !okStart || !okEnd || end <= start {
			return Invalid("hours")
		}
	}
	return nil
}

// apply sets the fields of change on the page and checks them (not the address: see checkBookingAddress).
func (p *BookingPage) apply(change BookingPageChange) error {
	set := func(target *string, value *string, field string, maxChars int, multiline, required bool) error {
		if value == nil {
			return nil
		}
		text, ok := bookingText(*value, maxChars, multiline)
		if !ok || required && text == "" {
			return Invalid(field)
		}
		*target = text
		return nil
	}
	number := func(target *int64, value *int64, field string, low, high int64) error {
		if value == nil {
			return nil
		}
		if *value < low || *value > high {
			return Invalid(field)
		}
		*target = *value
		return nil
	}
	if change.Timezone != nil {
		if _, ok := loadZone(*change.Timezone); !ok {
			return Invalid("timezone")
		}
		p.Timezone = *change.Timezone
	}
	if change.Hours != nil {
		if err := checkHours(*change.Hours); err != nil {
			return err
		}
		p.Hours = *change.Hours
	}
	if change.AddressID != nil {
		p.AddressID = *change.AddressID
	}
	if change.Active != nil {
		p.Active = *change.Active
	}
	return errors.Join(
		set(&p.Title, change.Title, "title", bookingTitleMaxChars, false, true),
		set(&p.Description, change.Description, "description", bookingDescriptionMaxChars, true, false),
		set(&p.Location, change.Location, "location", bookingLocationMaxChars, false, false),
		number(&p.DurationMinutes, change.DurationMinutes, "duration_minutes", 5, 480),
		number(&p.BufferMinutes, change.BufferMinutes, "buffer_minutes", 0, 240),
		number(&p.NoticeMinutes, change.NoticeMinutes, "notice_minutes", 0, 20160),
		number(&p.HorizonDays, change.HorizonDays, "horizon_days", 1, 60),
	)
}

// guest checks what the guest sent.
func (n NewBooking) guest(page *BookingPage) (NewBooking, error) {
	name, ok := bookingText(n.Name, bookingNameMaxChars, false)
	// The name goes into mail to an address nobody has checked: it must not carry a link.
	if !ok || name == "" || strings.ContainsAny(name, "/@<>") || domainLike.MatchString(name) {
		return n, Invalid("name")
	}
	address, err := mail.NormalizeAddress(strings.TrimSpace(n.Email))
	if err != nil {
		return n, Invalid("email")
	}
	note, ok := bookingText(n.Note, bookingNoteMaxChars, true)
	if !ok {
		return n, Invalid("note")
	}
	if n.Timezone == "" {
		n.Timezone = page.Timezone
	}
	if _, ok := loadZone(n.Timezone); !ok {
		return n, Invalid("timezone")
	}
	n.Name, n.Email, n.Note = name, address.String(), note
	return n, nil
}

// ---- Pages ----

const bookingPageSelect = "SELECT p.id, p.address_id, a.local_part || '@' || d.name, COALESCE(a.sender_name, mb.name), " +
	"p.slug, p.title, p.description, p.location, p.timezone, p.hours, p.duration_minutes, p.buffer_minutes, " +
	"p.notice_minutes, p.horizon_days, p.active, p.created_at, p.updated_at, p.workspace_id, p.membership_id, " +
	"a.mailbox_id, a.domain_id FROM mail_booking_pages p JOIN mail_addresses a ON a.id = p.address_id " +
	"JOIN mail_domains d ON d.id = a.domain_id JOIN mailboxes mb ON mb.id = a.mailbox_id "

func (s *Store) scanBookingPage(row draftsRow) (*BookingPage, error) {
	var page BookingPage
	var slug, hours string
	var active int64
	if err := row.Scan(&page.ID, &page.AddressID, &page.Address, &page.HostName, &slug, &page.Title, &page.Description,
		&page.Location, &page.Timezone, &hours, &page.DurationMinutes, &page.BufferMinutes, &page.NoticeMinutes,
		&page.HorizonDays, &active, &page.CreatedAt, &page.UpdatedAt, &page.workspaceID, &page.membershipID,
		&page.mailboxID, &page.domainID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	page.Active = active != 0
	page.URL = s.publicOrigin + "/book/" + slug
	return &page, json.Unmarshal([]byte(hours), &page.Hours)
}

func (s *Store) bookingPage(ctx context.Context, q db.Querier, membershipID, pageID id.ID) (*BookingPage, error) {
	return s.scanBookingPage(q.QueryRowContext(ctx, bookingPageSelect+"WHERE p.id = $1 AND p.membership_id = $2",
		pageID, membershipID))
}

// publicBookingPage is an active page by its slug, in a workspace that is not in the trash.
func (s *Store) publicBookingPage(ctx context.Context, q db.Querier, slug string) (*BookingPage, error) {
	return s.scanBookingPage(q.QueryRowContext(ctx, bookingPageSelect+
		"JOIN workspaces w ON w.id = p.workspace_id WHERE p.slug = $1 AND p.active = 1 AND w.deleted_at IS NULL", slug))
}

// ListBookingPages is the member's own booking pages by title.
func (s *Store) ListBookingPages(ctx context.Context, membershipID id.ID) ([]BookingPage, error) {
	rows, err := s.database.Pool().QueryContext(ctx, bookingPageSelect+
		"WHERE p.membership_id = $1 ORDER BY lower(p.title), p.id", membershipID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	pages := []BookingPage{}
	for rows.Next() {
		page, err := s.scanBookingPage(rows)
		if err != nil {
			return nil, err
		}
		pages = append(pages, *page)
	}
	return pages, rows.Err()
}

// bookingSlug is the title in ASCII letters and digits, then 50 random bits.
func bookingSlug(title string) string {
	var words strings.Builder
	for _, r := range strings.ToLower(title) {
		switch {
		case words.Len() >= 40:
		case r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			words.WriteRune(r)
		case words.Len() > 0 && !strings.HasSuffix(words.String(), "-"):
			words.WriteByte('-')
		}
	}
	var random [7]byte
	_, _ = rand.Read(random[:]) // never fails (it panics when the OS has no entropy)
	suffix := strings.ToLower(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(random[:]))[:10]
	return strings.TrimLeft(strings.TrimRight(words.String(), "-")+"-"+suffix, "-")
}

// CreateBookingPage makes a page of the member. The address must be one they can send as.
func (s *Store) CreateBookingPage(ctx context.Context, membershipID, workspaceID id.ID, change BookingPageChange,
	now timestamp.Millis) (*BookingPage, error) {
	if change.Title == nil {
		return nil, Invalid("title")
	}
	page := &BookingPage{Timezone: "UTC", Hours: []BookingHours{}, DurationMinutes: 30, NoticeMinutes: 240,
		HorizonDays: 30, Active: true}
	for day := 1; day <= 5; day++ {
		page.Hours = append(page.Hours, BookingHours{Day: day, Start: "09:00", End: "17:00"})
	}
	if change.AddressID == nil {
		addresses, err := s.FromAddresses(ctx, membershipID, workspaceID, nil)
		if err != nil {
			return nil, err
		}
		if len(addresses) == 0 {
			return nil, Invalid("address_id")
		}
		change.AddressID = &addresses[0].AddressID
	}
	tx, err := s.database.WorkspaceTransaction(ctx, workspaceID.String())
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var zone sql.NullString
	var pages int64
	if err := tx.QueryRowContext(ctx, "SELECT u.timezone, (SELECT CAST(COUNT(*) AS BIGINT) FROM mail_booking_pages p "+
		"WHERE p.membership_id = ms.id) FROM memberships ms JOIN users u ON u.id = ms.user_id WHERE ms.id = $1",
		membershipID).Scan(&zone, &pages); err != nil {
		return nil, err
	}
	if pages >= bookingPagesMax {
		return nil, Conflict("booking_pages_limit")
	}
	if _, ok := loadZone(zone.String); ok {
		page.Timezone = zone.String
	}
	if err := page.apply(change); err != nil {
		return nil, err
	}
	pageID := id.New()
	if err := s.writeBookingPage(ctx, tx, workspaceID, membershipID, page, now, "INSERT INTO mail_booking_pages "+
		"(address_id, title, description, location, timezone, hours, duration_minutes, buffer_minutes, "+
		"notice_minutes, horizon_days, active, updated_at, id, workspace_id, membership_id, slug, created_at) "+
		"VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $12)",
		pageID, workspaceID, membershipID, bookingSlug(page.Title)); err != nil {
		return nil, err
	}
	created, err := s.bookingPage(ctx, tx, membershipID, pageID)
	if err != nil {
		return nil, err
	}
	return created, tx.Commit()
}

// UpdateBookingPage changes a page of the member. Times booked already stay as they are.
func (s *Store) UpdateBookingPage(ctx context.Context, membershipID, workspaceID, pageID id.ID,
	change BookingPageChange, now timestamp.Millis) (*BookingPage, error) {
	tx, err := s.database.WorkspaceTransaction(ctx, workspaceID.String())
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	page, err := s.bookingPage(ctx, tx, membershipID, pageID)
	if err != nil {
		return nil, err
	}
	if err := page.apply(change); err != nil {
		return nil, err
	}
	if err := s.writeBookingPage(ctx, tx, workspaceID, membershipID, page, now, "UPDATE mail_booking_pages SET "+
		"address_id = $1, title = $2, description = $3, location = $4, timezone = $5, hours = $6, "+
		"duration_minutes = $7, buffer_minutes = $8, notice_minutes = $9, horizon_days = $10, active = $11, "+
		"updated_at = $12 WHERE id = $13", pageID); err != nil {
		return nil, err
	}
	updated, err := s.bookingPage(ctx, tx, membershipID, pageID)
	if err != nil {
		return nil, err
	}
	return updated, tx.Commit()
}

// writeBookingPage checks the page's address and runs query with the page's fields as $1 to $12, then more.
func (s *Store) writeBookingPage(ctx context.Context, tx *sql.Tx, workspaceID, membershipID id.ID, page *BookingPage,
	now timestamp.Millis, query string, more ...any) error {
	if err := checkSendable(ctx, tx, workspaceID, membershipID, page.AddressID); err != nil {
		if errors.Is(err, ErrNotFound) {
			return Invalid("address_id")
		}
		return err
	}
	hours, err := jsonx.Marshal(page.Hours)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, query, append([]any{page.AddressID, page.Title, page.Description, page.Location,
		page.Timezone, string(hours), page.DurationMinutes, page.BufferMinutes, page.NoticeMinutes, page.HorizonDays,
		boolInt(page.Active), now}, more...)...)
	return err
}

// DeleteBookingPage deletes a page of the member. Its bookings stay.
func (s *Store) DeleteBookingPage(ctx context.Context, membershipID, pageID id.ID) error {
	result, err := s.database.Pool().ExecContext(ctx,
		"DELETE FROM mail_booking_pages WHERE id = $1 AND membership_id = $2", pageID, membershipID)
	if err != nil {
		return err
	}
	if deleted, err := result.RowsAffected(); err != nil {
		return err
	} else if deleted == 0 {
		return ErrNotFound
	}
	return nil
}

// ---- Free times ----

// bookedSpan is a time the host is taken, with the buffer it keeps itself.
type bookedSpan struct{ start, end, buffer int64 }

// starts is every start inside the page's hours, notice and horizon, oldest first, whether booked or not.
func (p *BookingPage) starts(now timestamp.Millis) []timestamp.Millis {
	zone, ok := loadZone(p.Timezone)
	if !ok {
		return nil
	}
	earliest := now.Int64() + p.NoticeMinutes*60_000
	latest := now.Int64() + p.HorizonDays*24*3_600_000
	step := int(min(p.DurationMinutes, bookingStepMaxMinutes))
	today := now.Time().In(zone)
	found := []timestamp.Millis{}
	for offset := 0; offset <= int(p.HorizonDays); offset++ {
		// Noon exists on every day, also where a clock change removes midnight.
		day := time.Date(today.Year(), today.Month(), today.Day()+offset, 12, 0, 0, 0, zone)
		weekday := int(day.Weekday())
		if weekday == 0 {
			weekday = 7
		}
		for _, window := range p.Hours {
			if window.Day != weekday {
				continue
			}
			open, _ := clockMinutes(window.Start)
			closing, _ := clockMinutes(window.End)
			end := time.Date(day.Year(), day.Month(), day.Day(), closing/60, closing%60, 0, 0, zone).UnixMilli()
			for minute := open; minute < closing; minute += step {
				at := time.Date(day.Year(), day.Month(), day.Day(), minute/60, minute%60, 0, 0, zone)
				// A clock change skips this time of the day.
				if at.Hour()*60+at.Minute() != minute {
					continue
				}
				start := at.UnixMilli()
				if start >= earliest && start <= latest && start+p.DurationMinutes*60_000 <= end {
					found = append(found, timestamp.Millis(start))
				}
			}
		}
	}
	slices.Sort(found)
	return slices.Compact(found)
}

// free is whether a meeting at start keeps the buffer to every booked span: the page's or the span's, the longer one.
func (p *BookingPage) free(start timestamp.Millis, booked []bookedSpan) bool {
	from, to := start.Int64(), start.Int64()+p.DurationMinutes*60_000
	return !slices.ContainsFunc(booked, func(span bookedSpan) bool {
		buffer := max(p.BufferMinutes*60_000, span.buffer)
		return span.start < to+buffer && span.end > from-buffer
	})
}

// bookedSpans is when the host of a page is taken: their confirmed bookings that are not over, and the busy events of
// their calendar.
func bookedSpans(ctx context.Context, q db.Querier, page *BookingPage, now timestamp.Millis) ([]bookedSpan, error) {
	// A buffer reaches back to a meeting that has just ended.
	rows, err := q.QueryContext(ctx, "SELECT b.starts_at, b.ends_at, COALESCE(p.buffer_minutes, 0) * 60000 "+
		"FROM mail_bookings b LEFT JOIN mail_booking_pages p ON p.id = b.page_id WHERE b.membership_id = $1 "+
		"AND b.status = 'confirmed' AND b.ends_at > $2", page.membershipID, now.Int64()-240*60_000)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var spans []bookedSpan
	for rows.Next() {
		var span bookedSpan
		if err := rows.Scan(&span.start, &span.end, &span.buffer); err != nil {
			return nil, err
		}
		spans = append(spans, span)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var hostID id.ID
	if err := q.QueryRowContext(ctx, "SELECT user_id FROM memberships WHERE id = $1", page.membershipID).Scan(&hostID); err != nil {
		return nil, err
	}
	// The buffer reaches past the horizon, and a meeting past its start.
	busy, err := calendar.Busy(ctx, q, page.workspaceID, hostID, now-240*60_000,
		now+timestamp.Millis((page.HorizonDays+1)*linksDayMS))
	for _, span := range busy {
		spans = append(spans, bookedSpan{start: span.Start.Int64(), end: span.End.Int64()})
	}
	return spans, err
}

func (s *Store) slots(ctx context.Context, page *BookingPage, now timestamp.Millis) ([]timestamp.Millis, error) {
	booked, err := bookedSpans(ctx, s.database.Pool(), page, now)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(page.starts(now), func(start timestamp.Millis) bool { return !page.free(start, booked) }), nil
}

// BookingSlots is the free times of a page of the member.
func (s *Store) BookingSlots(ctx context.Context, membershipID, pageID id.ID, now timestamp.Millis) (*BookingPage,
	[]timestamp.Millis, error) {
	page, err := s.bookingPage(ctx, s.database.Pool(), membershipID, pageID)
	if err != nil {
		return nil, nil, err
	}
	slots, err := s.slots(ctx, page, now)
	return page, slots, err
}

// ---- The public side ----

// bookingHit counts a public request of a client address (ErrRateLimited over the limit).
func (s *Store) bookingHit(ctx context.Context, client *netip.Addr, kind string, limit int64, now timestamp.Millis) error {
	bucket := "unknown"
	if client != nil {
		bucket = httpx.RateLimitIP(*client).String()
	}
	ok, err := s.linkHit(ctx, "booking:"+kind+":"+bucket, linksFloorDiv(now.Int64(), 60_000), limit)
	if err != nil {
		return err
	}
	if !ok {
		return ErrRateLimited
	}
	return nil
}

// PublicPage is an active page and its free times, for anyone with the link. A page that cannot send its
// confirmation now has no free times.
func (s *Store) PublicPage(ctx context.Context, slug string, client *netip.Addr, now timestamp.Millis) (
	*PublicBookingPage, error) {
	if err := s.bookingHit(ctx, client, "read", BookingReadMinuteLimit, now); err != nil {
		return nil, err
	}
	page, err := s.publicBookingPage(ctx, s.database.Pool(), slug)
	if err != nil {
		return nil, err
	}
	view := &PublicBookingPage{Title: page.Title, Description: page.Description, HostName: page.HostName,
		Timezone: page.Timezone, DurationMinutes: page.DurationMinutes, Slots: []timestamp.Millis{}}
	if _, err := s.bookingRoute(ctx, page); err != nil {
		var refusal *Error
		if errors.As(err, &refusal) {
			return view, nil
		}
		return nil, err
	}
	view.Slots, err = s.slots(ctx, page, now)
	return view, err
}

// bookingRoute is the send route of the page's address; a refusal when its mail cannot go now.
func (s *Store) bookingRoute(ctx context.Context, page *BookingPage) (*id.ID, error) {
	// The billing guard reads the workspace of a route, which the public ones do not have.
	if readOnly, err := hooks.WorkspaceReadOnly(ctx, page.workspaceID); err != nil {
		return nil, err
	} else if readOnly {
		return nil, Conflict("booking_unavailable")
	}
	if err := bookingSender(ctx, s.database.Pool(), page); err != nil {
		return nil, err
	}
	readiness, err := s.SendReadiness(ctx, page.domainID, &page.mailboxID)
	if err != nil {
		return nil, err
	}
	if !readiness.IsReady() {
		return nil, NotReady(readiness.Reason)
	}
	return s.openRoute(ctx, page.workspaceID, page.domainID)
}

// bookingSender is a refusal when the host can no longer send as the page's address (they left a shared mailbox).
func bookingSender(ctx context.Context, q db.Querier, page *BookingPage) error {
	err := checkSendable(ctx, q, page.workspaceID, page.membershipID, page.AddressID)
	if errors.Is(err, ErrNotFound) {
		return Conflict("booking_unavailable")
	}
	return err
}

// openRoute is the route a domain sends through; Conflict("sending_paused") when the workspace is paused on it.
func (s *Store) openRoute(ctx context.Context, workspaceID, domainID id.ID) (*id.ID, error) {
	pool := s.database.Pool()
	var routeText, kind, settings string
	err := pool.QueryRowContext(ctx, routeSettingsSQL, domainID).Scan(&routeText, &kind, &settings)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, NotReady(NotReadyNoRoute)
	}
	if err != nil {
		return nil, err
	}
	route, err := parseID(routeText)
	if err != nil {
		return nil, err
	}
	limited, err := routeLimited(ctx, pool, &route)
	if err != nil || !limited {
		return &route, err
	}
	if isPaused, err := paused(ctx, pool, workspaceID); err != nil {
		return nil, err
	} else if isPaused {
		return nil, Conflict("sending_paused")
	}
	return &route, nil
}

// BookPublic books a time for a guest who has the link.
func (s *Store) BookPublic(ctx context.Context, slug string, input NewBooking, client *netip.Addr,
	now timestamp.Millis) (*PublicBooking, error) {
	if err := s.bookingHit(ctx, client, "write", BookingWriteMinuteLimit, now); err != nil {
		return nil, err
	}
	page, err := s.publicBookingPage(ctx, s.database.Pool(), slug)
	if err != nil {
		return nil, err
	}
	booking, err := s.book(ctx, page, input, now)
	var refusal *Error
	if errors.As(err, &refusal) && (refusal.Kind == KindNotReady || refusal.Code == "sending_paused") {
		// Why the host cannot send is not the guest's business.
		return nil, Conflict("booking_unavailable")
	}
	if err != nil {
		return nil, err
	}
	return &PublicBooking{Title: booking.Title, HostName: page.HostName, Location: booking.Location,
		StartsAt: booking.StartsAt, EndsAt: booking.EndsAt, Timezone: booking.GuestTimezone, Status: booking.Status,
		CanCancel: true}, nil
}

// CreateBooking books a time of the member's own page for a guest.
func (s *Store) CreateBooking(ctx context.Context, membershipID, pageID id.ID, input NewBooking,
	now timestamp.Millis) (*Booking, error) {
	page, err := s.bookingPage(ctx, s.database.Pool(), membershipID, pageID)
	if err != nil {
		return nil, err
	}
	return s.book(ctx, page, input, now)
}

// book writes the booking, its confirmation and the send job in one transaction. The workspace's write lock is held
// from the check of the time to the insert, so two guests cannot get the same time.
func (s *Store) book(ctx context.Context, page *BookingPage, input NewBooking, now timestamp.Millis) (*Booking, error) {
	input, err := input.guest(page)
	if err != nil {
		return nil, err
	}
	route, err := s.bookingRoute(ctx, page)
	if err != nil {
		return nil, err
	}
	tx, err := s.database.WorkspaceTransaction(ctx, page.workspaceID.String())
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	// The page as it is now: its host may have changed it. The route is of the address it had.
	addressID := page.AddressID
	page, err = s.bookingPage(ctx, tx, page.membershipID, page.ID)
	if err != nil {
		return nil, err
	}
	if page.AddressID != addressID {
		return nil, Conflict("booking_unavailable")
	}
	if err := bookingSender(ctx, tx, page); err != nil {
		return nil, err
	}
	booked, err := bookedSpans(ctx, tx, page, now)
	if err != nil {
		return nil, err
	}
	if !page.Active || !slices.Contains(page.starts(now), input.StartsAt) || !page.free(input.StartsAt, booked) {
		return nil, Conflict("slot_taken")
	}
	var toCome, lastDay int64
	if err := tx.QueryRowContext(ctx, "SELECT (SELECT CAST(COUNT(*) AS BIGINT) FROM mail_bookings "+
		"WHERE membership_id = $1 AND guest_email = $2 AND status = 'confirmed' AND ends_at > $3), "+
		"(SELECT CAST(COUNT(*) AS BIGINT) FROM mail_bookings WHERE page_id = $4 AND created_at > $5)",
		page.membershipID, input.Email, now, page.ID, now.Int64()-linksDayMS).Scan(&toCome, &lastDay); err != nil {
		return nil, err
	}
	if toCome >= bookingGuestMax {
		return nil, Conflict("booking_limit")
	}
	if lastDay >= BookingPageDayLimit {
		return nil, ErrRateLimited
	}
	booking := &Booking{ID: id.New(), PageID: &page.ID, Title: page.Title, Location: page.Location,
		StartsAt: input.StartsAt, EndsAt: input.StartsAt + timestamp.Millis(page.DurationMinutes*60_000),
		GuestName: input.Name, GuestEmail: input.Email, GuestTimezone: input.Timezone, Note: input.Note,
		Status: "confirmed", CreatedAt: now}
	outboundID, err := queueBookingMail(ctx, tx, page.workspaceID, page.membershipID, page.mailboxID, route,
		confirmationMail(booking, page), now)
	if err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO mail_bookings (id, workspace_id, membership_id, page_id, address_id, "+
		"outbound_id, title, location, starts_at, ends_at, guest_name, guest_email, guest_timezone, note, status, "+
		"created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, "+
		"'confirmed', $15, $15)", booking.ID, page.workspaceID, page.membershipID, page.ID, page.AddressID,
		outboundID, booking.Title, booking.Location, booking.StartsAt, booking.EndsAt, booking.GuestName,
		booking.GuestEmail, booking.GuestTimezone, booking.Note, now); err != nil {
		return nil, err
	}
	return booking, tx.Commit()
}

// ---- Bookings ----

const bookingSelect = "SELECT b.id, b.page_id, b.title, b.location, b.starts_at, b.ends_at, b.guest_name, " +
	"b.guest_email, b.guest_timezone, b.note, b.status, b.cancelled_by, b.cancel_reason, " +
	"(SELECT tm.thread_id FROM mail_outbound o JOIN mail_thread_messages tm ON tm.message_id = o.message_id " +
	"AND tm.mailbox_id = o.mailbox_id WHERE o.id = b.outbound_id), b.created_at FROM mail_bookings b "

func scanBooking(row draftsRow, more ...any) (*Booking, error) {
	var booking Booking
	err := row.Scan(append([]any{&booking.ID, &booking.PageID, &booking.Title, &booking.Location, &booking.StartsAt,
		&booking.EndsAt, &booking.GuestName, &booking.GuestEmail, &booking.GuestTimezone, &booking.Note,
		&booking.Status, &booking.CancelledBy, &booking.CancelReason, &booking.ThreadID, &booking.CreatedAt},
		more...)...)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &booking, err
}

// ListBookings is the member's bookings: the confirmed ones to come, the next first; or with past, the ones that are
// over or cancelled, the last first. At most BookingListMax.
func (s *Store) ListBookings(ctx context.Context, membershipID id.ID, past bool, now timestamp.Millis) ([]Booking, error) {
	condition := "b.status = 'confirmed' AND b.ends_at > $2 ORDER BY b.starts_at, b.id"
	if past {
		condition = "(b.status = 'cancelled' OR b.ends_at <= $2) ORDER BY b.starts_at DESC, b.id"
	}
	rows, err := s.database.Pool().QueryContext(ctx, bookingSelect+"WHERE b.membership_id = $1 AND "+condition+
		" LIMIT $3", membershipID, now, int64(BookingListMax))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	bookings := []Booking{}
	for rows.Next() {
		booking, err := scanBooking(rows)
		if err != nil {
			return nil, err
		}
		bookings = append(bookings, *booking)
	}
	return bookings, rows.Err()
}

// CancelBooking cancels a booking to come as its host. The guest gets a mail that takes it out of their calendar.
func (s *Store) CancelBooking(ctx context.Context, membershipID, workspaceID, bookingID id.ID, reason string,
	now timestamp.Millis) (*Booking, error) {
	return s.cancelBooking(ctx, workspaceID, "b.id = $1 AND b.membership_id = $2", []any{bookingID, membershipID},
		"host", reason, now)
}

// guestBooking is the workspace, the host's name, and the slug of the active page of the booking of a guest's token.
func (s *Store) guestBooking(ctx context.Context, token string) (workspaceID id.ID, host string, slug *string, err error) {
	if token == "" || len(token) > linksTokenMax {
		return workspaceID, "", nil, ErrNotFound
	}
	// Found by the hash of the token, like a file link: the lookup does not leak the token by timing.
	err = s.database.Pool().QueryRowContext(ctx, "SELECT b.workspace_id, COALESCE(a.sender_name, mb.name, ''), p.slug "+
		"FROM mail_bookings b JOIN workspaces w ON w.id = b.workspace_id AND w.deleted_at IS NULL "+
		"LEFT JOIN mail_addresses a ON a.id = b.address_id LEFT JOIN mailboxes mb ON mb.id = a.mailbox_id "+
		"LEFT JOIN mail_booking_pages p ON p.id = b.page_id AND p.active = 1 WHERE b.token_sha256 = $1",
		tokenHash(token)).Scan(&workspaceID, &host, &slug)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return workspaceID, host, slug, err
}

func guestView(booking *Booking, host string, slug *string, now timestamp.Millis) *PublicBooking {
	view := &PublicBooking{Title: booking.Title, HostName: host, Location: booking.Location, StartsAt: booking.StartsAt,
		EndsAt: booking.EndsAt, Timezone: booking.GuestTimezone, Status: booking.Status,
		CanCancel: booking.Status == "confirmed" && booking.StartsAt > now}
	if slug != nil {
		path := "/book/" + *slug
		view.BookingPath = &path
	}
	return view
}

// GuestBooking is a booking by its guest's token (ErrNotFound for any other text).
func (s *Store) GuestBooking(ctx context.Context, token string, client *netip.Addr, now timestamp.Millis) (
	*PublicBooking, error) {
	if err := s.bookingHit(ctx, client, "read", BookingReadMinuteLimit, now); err != nil {
		return nil, err
	}
	_, host, slug, err := s.guestBooking(ctx, token)
	if err != nil {
		return nil, err
	}
	booking, err := scanBooking(s.database.Pool().QueryRowContext(ctx, bookingSelect+"WHERE b.token_sha256 = $1",
		tokenHash(token)))
	if err != nil {
		return nil, err
	}
	return guestView(booking, host, slug, now), nil
}

// CancelGuestBooking cancels a booking to come as its guest.
func (s *Store) CancelGuestBooking(ctx context.Context, token, reason string, client *netip.Addr,
	now timestamp.Millis) (*PublicBooking, error) {
	if err := s.bookingHit(ctx, client, "write", BookingWriteMinuteLimit, now); err != nil {
		return nil, err
	}
	workspaceID, host, slug, err := s.guestBooking(ctx, token)
	if err != nil {
		return nil, err
	}
	booking, err := s.cancelBooking(ctx, workspaceID, "b.token_sha256 = $1", []any{tokenHash(token)}, "guest", reason, now)
	if err != nil {
		return nil, err
	}
	return guestView(booking, host, slug, now), nil
}

// cancelBooking cancels the booking of where. One that is cancelled already stays as it is, and no second mail goes.
func (s *Store) cancelBooking(ctx context.Context, workspaceID id.ID, where string, args []any, by, reason string,
	now timestamp.Millis) (*Booking, error) {
	reason, ok := bookingText(reason, bookingReasonMaxChars, true)
	if !ok {
		return nil, Invalid("reason")
	}
	tx, err := s.database.WorkspaceTransaction(ctx, workspaceID.String())
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	booking, err := scanBooking(tx.QueryRowContext(ctx, bookingSelect+"WHERE "+where, args...))
	if err != nil {
		return nil, err
	}
	if booking.Status == "cancelled" {
		return booking, nil
	}
	if booking.StartsAt <= now {
		return nil, Conflict("booking_started")
	}
	booking.Status, booking.CancelledBy, booking.CancelReason = "cancelled", &by, reason
	if _, err := tx.ExecContext(ctx, "UPDATE mail_bookings SET status = 'cancelled', cancelled_by = $1, "+
		"cancel_reason = $2, updated_at = $3 WHERE id = $4", by, reason, now, booking.ID); err != nil {
		return nil, err
	}
	var membershipID id.ID
	var addressID, mailboxID, outboundID, routeID, parentID *id.ID
	if err := tx.QueryRowContext(ctx, "SELECT b.membership_id, a.id, a.mailbox_id, o.id, "+
		"COALESCE(d.send_route_id, (SELECT s.mail_send_route_id FROM instance_settings s WHERE s.id = 1)), "+
		"o.message_id FROM mail_bookings b LEFT JOIN mail_addresses a ON a.id = b.address_id "+
		"LEFT JOIN mail_domains d ON d.id = a.domain_id LEFT JOIN mail_outbound o ON o.id = b.outbound_id "+
		"WHERE b.id = $1", booking.ID).Scan(&membershipID, &addressID, &mailboxID, &outboundID, &routeID,
		&parentID); err != nil {
		return nil, err
	}
	if outboundID != nil {
		// A confirmation that still waits must not arrive after its cancellation; ClaimRecipients stops a released one.
		if _, err := tx.ExecContext(ctx, "UPDATE mail_outbound SET status = 'cancelled', hold_reason = NULL, "+
			"updated_at = $1 WHERE id = $2 AND status = 'held'", now, outboundID); err != nil {
			return nil, err
		}
	}
	// Without its address there is nobody to send as: the booking is cancelled without a mail.
	if addressID != nil && mailboxID != nil {
		auto := cancellationMail(booking, *addressID)
		if parentID != nil && booking.ThreadID != nil {
			auto.ParentMessageID, auto.ThreadID = parentID.String(), booking.ThreadID.String()
		}
		if _, err := queueBookingMail(ctx, tx, workspaceID, membershipID, *mailboxID, routeID, auto, now); err != nil {
			return nil, err
		}
	}
	return booking, tx.Commit()
}

// ---- Mail ----

// staleConfirmation is whether the message confirms a booking that is cancelled now: it must not go any more.
func staleConfirmation(ctx context.Context, q db.Querier, outboundID id.ID) (bool, error) {
	var stale int64
	err := q.QueryRowContext(ctx, "SELECT CAST(COUNT(*) AS BIGINT) FROM mail_bookings WHERE outbound_id = $1 "+
		"AND status = 'cancelled'", outboundID).Scan(&stale)
	return stale > 0, err
}

func queueBookingMail(ctx context.Context, tx *sql.Tx, workspaceID, membershipID, mailboxID id.ID, route *id.ID,
	auto autoReply, now timestamp.Millis) (id.ID, error) {
	encoded, err := jsonx.Marshal(auto)
	if err != nil {
		return id.ID{}, err
	}
	return queueAutomatic(ctx, tx, workspaceID, membershipID, mailboxID, route, string(encoded), false, now)
}

// bookingWhen is the time in a time zone, such as "Tuesday 5 January 2027, 15:00 to 15:30 (Europe/Madrid)".
func bookingWhen(booking *Booking, zoneName string) string {
	zone, ok := loadZone(zoneName)
	if !ok {
		zone = time.UTC
	}
	start, end := booking.StartsAt.Time().In(zone), booking.EndsAt.Time().In(zone)
	return start.Format("Monday 2 January 2006, 15:04") + " to " + end.Format("15:04") + " (" + zoneName + ")"
}

func bookingAuto(booking *Booking, addressID id.ID, method mail.CalendarMethod, subject, html string) autoReply {
	return autoReply{FromAddressID: addressID.String(), To: booking.GuestEmail, Subject: subject, BodyHTML: html,
		Booking: &bookingMail{Method: method, BookingID: booking.ID.String(), Title: booking.Title,
			Location: booking.Location, StartsAt: booking.StartsAt.Int64(), EndsAt: booking.EndsAt.Int64(),
			GuestName: booking.GuestName, GuestEmail: booking.GuestEmail}}
}

func confirmationMail(booking *Booking, page *BookingPage) autoReply {
	html := "<p>Hi " + escapeHTML(booking.GuestName) + ",</p><p>Your booking with " + escapeHTML(page.HostName) +
		" is confirmed.</p><p><strong>" + escapeHTML(booking.Title) + "</strong><br>" + escapeHTML(bookingWhen(booking, booking.GuestTimezone))
	// The host reads this mail too.
	if page.Timezone != booking.GuestTimezone {
		html += "<br>" + escapeHTML(bookingWhen(booking, page.Timezone))
	}
	if booking.Location != "" {
		location := escapeHTML(booking.Location)
		if strings.HasPrefix(booking.Location, "https://") && !strings.ContainsRune(booking.Location, ' ') {
			location = `<a href="` + location + `">` + location + "</a>"
		}
		html += "<br>" + location
	}
	return bookingAuto(booking, page.AddressID, mail.CalendarRequest, "Booked: "+booking.Title+", "+
		bookingWhen(booking, booking.GuestTimezone), html+"</p>")
}

// bookingCancelBlock ends a confirmation: the release adds it with the guest's link.
func bookingCancelBlock(cancelURL string) string {
	link := escapeHTML(cancelURL)
	return `<p>To cancel or to pick another time, open <a href="` + link + `">` + link + "</a></p>"
}

func cancellationMail(booking *Booking, addressID id.ID) autoReply {
	html := "<p>Hi " + escapeHTML(booking.GuestName) + ",</p><p>This booking is cancelled.</p><p><strong>" +
		escapeHTML(booking.Title) + "</strong><br>" + escapeHTML(bookingWhen(booking, booking.GuestTimezone)) + "</p>"
	if booking.CancelReason != "" {
		html += "<p>Reason: " + strings.ReplaceAll(escapeHTML(booking.CancelReason), "\n", "<br>") + "</p>"
	}
	return bookingAuto(booking, addressID, mail.CalendarCancel, "Cancelled: "+booking.Title+", "+bookingWhen(booking, booking.GuestTimezone), html)
}

// bookingThreadToInbox puts the thread of a booking's mail in the inbox, unread for every reader: for the host it is
// news, not mail they wrote.
func bookingThreadToInbox(ctx context.Context, tx *sql.Tx, threadID id.ID, now timestamp.Millis) error {
	if _, err := tx.ExecContext(ctx, "UPDATE mail_threads SET folder = 'inbox', updated_at = $1 "+
		"WHERE id = $2 AND folder = 'archive'", now, threadID); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "UPDATE mail_thread_user_state SET last_read_at = NULL WHERE thread_id = $1", threadID)
	return err
}
