package calendar

import (
	"strings"
	"testing"
	"time"

	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
)

func at(text string) timestamp.Millis {
	parsed, err := time.Parse(time.RFC3339, text)
	if err != nil {
		panic(err)
	}
	return timestamp.Millis(parsed.UnixMilli())
}

func TestOccurrences(t *testing.T) {
	madrid, _ := time.LoadLocation("Europe/Madrid")
	until := "2027-01-20"
	for _, c := range []struct {
		name, start, from, to string
		allDay                bool
		repeat                *Repeat
		skip                  string
		want                  string
	}{
		{"once", "2027-01-05T09:00:00Z", "2027-01-01T00:00:00Z", "2027-02-01T00:00:00Z", false, nil, "", "01-05T09:00"},
		{"keeps its local time over a clock change (28 March)", "2027-03-26T09:00:00Z", "2027-03-27T00:00:00Z",
			"2027-03-30T00:00:00Z", false, &Repeat{Every: "day", Interval: 1}, "", "03-27T09:00 03-28T08:00 03-29T08:00"},
		{"every second week on two days", "2027-01-05T09:00:00Z", "2027-01-01T00:00:00Z", "2027-02-10T00:00:00Z", false,
			&Repeat{Every: "week", Interval: 2, Days: []int{2, 4}}, "2027-01-19",
			"01-05T09:00 01-07T09:00 01-21T09:00 02-02T09:00 02-04T09:00"},
		{"until is included", "2027-01-18T09:00:00Z", "2027-01-01T00:00:00Z", "2027-02-10T00:00:00Z", false,
			&Repeat{Every: "day", Interval: 1, Until: &until}, "", "01-18T09:00 01-19T09:00 01-20T09:00"},
		{"months without a 31st have none", "2027-01-31T09:00:00Z", "2027-01-01T00:00:00Z", "2027-06-01T00:00:00Z", false,
			&Repeat{Every: "month", Interval: 1}, "", "01-31T09:00 03-31T08:00 05-31T08:00"},
		{"far from the start", "2020-02-29T00:00:00Z", "2027-06-01T00:00:00Z", "2032-06-01T00:00:00Z", true,
			&Repeat{Every: "year", Interval: 1}, "", "02-29T00:00 02-29T00:00"},
		{"weekly, years later", "2015-01-06T09:00:00Z", "2027-01-04T00:00:00Z", "2027-01-18T00:00:00Z", false,
			&Repeat{Every: "week", Interval: 1, Days: []int{2}}, "", "01-05T09:00 01-12T09:00"},
	} {
		start := at(c.start)
		s := &series{start: start, end: start + 3_600_000, allDay: c.allDay, zone: madrid, repeat: c.repeat,
			skips: map[string]bool{c.skip: true}}
		if c.allDay {
			s.end = start + dayMs
		}
		var got []string
		for _, found := range s.between(at(c.from), at(c.to)) {
			got = append(got, found.Time().Format("01-02T15:04"))
		}
		if text := strings.Join(got, " "); text != c.want {
			t.Errorf("%s: %s, want %s", c.name, text, c.want)
		}
	}
}

func TestReminders(t *testing.T) {
	madrid, _ := time.LoadLocation("Europe/Madrid")
	daily := &series{start: at("2027-01-05T09:00:00Z"), end: at("2027-01-05T10:00:00Z"), zone: madrid,
		repeat: &Repeat{Every: "day", Interval: 1}, skips: map[string]bool{"2027-01-06": true}}
	due, start := daily.nextReminder(at("2027-01-05T08:50:00Z"), 10)
	if due == nil || *due != at("2027-01-07T08:50:00Z") || *start != at("2027-01-07T09:00:00Z") {
		t.Errorf("after a reminder comes the next day that is not skipped: %v %v", due, start)
	}
	// 9:00 in Madrid on the day.
	day := &series{start: at("2027-01-05T00:00:00Z"), end: at("2027-01-06T00:00:00Z"), allDay: true, zone: madrid}
	if due, _ := day.nextReminder(at("2027-01-01T00:00:00Z"), -540); due == nil || *due != at("2027-01-05T08:00:00Z") {
		t.Errorf("reminder of an all-day event: %v", due)
	}
	// The clocks go forward in Madrid that night: 9:00 is still 9:00, on the day and the day before.
	spring := &series{start: at("2027-03-28T00:00:00Z"), end: at("2027-03-29T00:00:00Z"), allDay: true, zone: madrid}
	for minutes, want := range map[int64]string{-540: "2027-03-28T07:00:00Z", 900: "2027-03-27T08:00:00Z"} {
		if due, _ := spring.nextReminder(at("2027-03-01T00:00:00Z"), minutes); due == nil || *due != at(want) {
			t.Errorf("reminder %d on a clock change: %v, want %s", minutes, due, want)
		}
	}
	if due, _ := day.nextReminder(at("2027-01-05T08:00:00Z"), -540); due != nil {
		t.Errorf("a second reminder: %v", due)
	}
}
