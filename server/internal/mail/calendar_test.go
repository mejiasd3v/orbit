package mail

import (
	"strings"
	"testing"
	"time"
)

func TestCalendarEventEscapesAndFolds(t *testing.T) {
	start := time.Date(2027, 1, 5, 14, 0, 0, 0, time.UTC)
	event := CalendarEvent{Method: CalendarRequest, UID: "x@orbit", Summary: "Intro; a, b\\c",
		Location: strings.Repeat("ñ", 80), Start: start, End: start.Add(30 * time.Minute), Stamp: start,
		Organizer: ComposedAddress{Name: "Ann", Address: "ann@one.test"},
		Guest:     ComposedAddress{Name: "Eve\"\r\nATTENDEE:mailto:x@y.test", Address: "eve@out.test"}}
	ics := event.ICS()
	for _, line := range strings.Split(strings.TrimSuffix(ics, "\r\n"), "\r\n") {
		if len(line) > 75 || strings.ContainsAny(line, "\r\n") {
			t.Errorf("line of %d octets: %q", len(line), line)
		}
	}
	unfolded := strings.ReplaceAll(ics, "\r\n ", "")
	for _, want := range []string{"METHOD:REQUEST\r\n", "DTSTART:20270105T140000Z\r\n", "DTEND:20270105T143000Z\r\n",
		`SUMMARY:Intro\; a\, b\\c` + "\r\n", "LOCATION:" + strings.Repeat("ñ", 80) + "\r\n",
		`ORGANIZER;CN="Ann":mailto:ann@one.test` + "\r\n",
		`ATTENDEE;CN="Eve'ATTENDEE:mailto:x@y.test";ROLE=`} {
		if !strings.Contains(unfolded, want) {
			t.Errorf("no %q in\n%s", want, unfolded)
		}
	}
	if strings.Count(unfolded, "\r\nATTENDEE") != 1 {
		t.Errorf("a name added a line:\n%s", unfolded)
	}
	event.Method = CalendarCancel
	if ics := event.ICS(); !strings.Contains(ics, "METHOD:CANCEL\r\n") || !strings.Contains(ics, "STATUS:CANCELLED\r\n") ||
		!strings.Contains(ics, "SEQUENCE:1\r\n") {
		t.Errorf("cancellation:\n%s", ics)
	}
}
