package mail

import (
	"strings"
	"time"
	"unicode/utf8"
)

// CalendarMethod is the iTIP method of an invitation (RFC 5546).
type CalendarMethod string

const (
	// CalendarRequest invites the guest to the event.
	CalendarRequest CalendarMethod = "REQUEST"
	// CalendarCancel takes the event out of the guest's calendar.
	CalendarCancel CalendarMethod = "CANCEL"
)

// CalendarEvent is one event with an organizer and one guest.
type CalendarEvent struct {
	Method CalendarMethod
	// UID names the event: a cancellation has the UID of its invitation.
	UID         string
	Summary     string
	Description string
	Location    string
	Start, End  time.Time
	// Stamp is when this object was made.
	Stamp     time.Time
	Organizer ComposedAddress
	Guest     ComposedAddress
}

// ICS writes the event as an iCalendar object (RFC 5545), with CRLF line ends and lines of at most 75 octets.
func (e CalendarEvent) ICS() string {
	const utc = "20060102T150405Z"
	sequence, status := "0", "CONFIRMED"
	if e.Method == CalendarCancel {
		sequence, status = "1", "CANCELLED"
	}
	var out strings.Builder
	line := func(name, value string) { foldLine(&out, name+":"+value) }
	line("BEGIN", "VCALENDAR")
	line("PRODID", "-//Orbit//Mail//EN")
	line("VERSION", "2.0")
	line("CALSCALE", "GREGORIAN")
	line("METHOD", string(e.Method))
	line("BEGIN", "VEVENT")
	line("UID", e.UID)
	line("DTSTAMP", e.Stamp.UTC().Format(utc))
	line("DTSTART", e.Start.UTC().Format(utc))
	line("DTEND", e.End.UTC().Format(utc))
	line("SEQUENCE", sequence)
	line("STATUS", status)
	line("SUMMARY", calendarText(e.Summary))
	if e.Description != "" {
		line("DESCRIPTION", calendarText(e.Description))
	}
	if e.Location != "" {
		line("LOCATION", calendarText(e.Location))
	}
	line("ORGANIZER"+calendarName(e.Organizer.Name), "mailto:"+e.Organizer.Address)
	// The guest picked the time, so they accepted it already: no RSVP comes back as mail.
	line("ATTENDEE"+calendarName(e.Guest.Name)+";ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=FALSE",
		"mailto:"+e.Guest.Address)
	line("END", "VEVENT")
	line("END", "VCALENDAR")
	return out.String()
}

// calendarText escapes a TEXT value (RFC 5545 section 3.3.11). Other control characters are dropped.
func calendarText(text string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.NewReplacer(`\`, `\\`, ";", `\;`, ",", `\,`, "\n", `\n`).Replace(text)
	return dropControls(text)
}

// calendarName is a CN parameter with its quotes; nothing without a name. A quoted value cannot hold a quote.
func calendarName(name string) string {
	name = strings.ReplaceAll(dropControls(name), `"`, "'")
	if name == "" {
		return ""
	}
	return `;CN="` + name + `"`
}

func dropControls(text string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r >= 0x7f && r <= 0x9f {
			return -1
		}
		return r
	}, text)
}

// foldLine writes one content line, folded at 75 octets between characters (RFC 5545 section 3.1).
func foldLine(out *strings.Builder, line string) {
	limit := 75
	for len(line) > limit {
		cut := limit
		for cut > 0 && !utf8.RuneStart(line[cut]) {
			cut--
		}
		out.WriteString(line[:cut] + "\r\n ")
		line = line[cut:]
		// The space that opens a folded line counts too.
		limit = 74
	}
	out.WriteString(line + "\r\n")
}
