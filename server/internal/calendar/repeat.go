package calendar

// The occurrences of an event. Each has at most one a day, so a day (YYYY-MM-DD in the event's zone) names it.

import (
	"slices"
	"time"
	_ "time/tzdata" // the zones do not depend on the host

	"github.com/coollabsio/orbit/server/internal/platform/timestamp"
)

const (
	dayMs     = 24 * 3_600_000
	dayLayout = "2006-01-02"
	// stepsMax ends the search for a next occurrence that never comes (29 February every 99 years).
	stepsMax = 2000
)

// Repeat is how an event repeats, by the local days of its zone.
type Repeat struct {
	// day, week, month or year. A month without the day (31, 29 February) has no occurrence.
	Every string `json:"every"`
	// 1 to 99: every second week is week with 2.
	Interval int64 `json:"interval"`
	// For week: 1 (Monday) to 7. The weekday of the start is always one of them.
	Days []int `json:"days"`
	// The last day that may have an occurrence, YYYY-MM-DD; null: no end.
	Until *string `json:"until"`
}

func isoWeekday(day time.Time) int {
	if day.Weekday() == time.Sunday {
		return 7
	}
	return int(day.Weekday())
}

// loadZone loads an IANA zone ("" and Local are none).
func loadZone(name string) (*time.Location, bool) {
	if name == "" || name == "Local" {
		return nil, false
	}
	zone, err := time.LoadLocation(name)
	return zone, err == nil
}

// series is the times of an event.
type series struct {
	start, end timestamp.Millis
	allDay     bool
	zone       *time.Location
	repeat     *Repeat
	skips      map[string]bool
}

// local is the zone of the event's days: the days of an all-day event are UTC days.
func (s *series) local() *time.Location {
	if s.allDay || s.zone == nil {
		return time.UTC
	}
	return s.zone
}

func (s *series) day(at timestamp.Millis) string { return at.Time().In(s.local()).Format(dayLayout) }

// each calls found with the start of each occurrence that ends after from, the first one first, until found returns
// false or there are no more.
func (s *series) each(from timestamp.Millis, found func(start timestamp.Millis) bool) {
	length := s.end - s.start
	emit := func(start timestamp.Millis) bool {
		if start+length <= from || s.skips[s.day(start)] {
			return true
		}
		return found(start)
	}
	if s.repeat == nil {
		emit(s.start)
		return
	}
	first := s.start.Time().In(s.local())
	interval := int(max(s.repeat.Interval, 1))
	// Skip the periods that are over, less one for clock changes and for the days inside a week.
	elapsed := int((from - length - s.start) / dayMs)
	perStep := map[string]int{"day": 1, "week": 7, "month": 31, "year": 366}[s.repeat.Every] * interval
	step := max(elapsed/perStep-1, 0)
	for range stepsMax {
		days := []time.Time{}
		date := func(year int, month time.Month, day int) time.Time {
			return time.Date(year, month, day, first.Hour(), first.Minute(), first.Second(), first.Nanosecond(), s.local())
		}
		switch s.repeat.Every {
		case "day":
			days = append(days, date(first.Year(), first.Month(), first.Day()+step*interval))
		case "week":
			monday := first.Day() - isoWeekday(first) + 1 + step*interval*7
			for _, weekday := range s.repeat.Days {
				days = append(days, date(first.Year(), first.Month(), monday+weekday-1))
			}
		default:
			year, month := first.Year(), int(first.Month())-1
			if s.repeat.Every == "year" {
				year += step * interval
			} else {
				month += step * interval
			}
			// Noon of the first of the month names the month; a day it does not have rolls over into the next.
			target := time.Date(year, time.Month(month+1), 1, 12, 0, 0, 0, time.UTC)
			if day := date(target.Year(), target.Month(), first.Day()); day.Day() == first.Day() {
				days = append(days, day)
			}
		}
		for _, day := range days {
			start := timestamp.Millis(day.UnixMilli())
			if start < s.start {
				continue
			}
			if s.repeat.Until != nil && s.day(start) > *s.repeat.Until {
				return
			}
			if !emit(start) {
				return
			}
		}
		step++
	}
}

// between is the starts of the occurrences that touch [from, to).
func (s *series) between(from, to timestamp.Millis) []timestamp.Millis {
	starts := []timestamp.Millis{}
	s.each(from, func(start timestamp.Millis) bool {
		if start >= to {
			return false
		}
		starts = append(starts, start)
		return true
	})
	return starts
}

// has is whether the event has an occurrence on day; start is its start.
func (s *series) has(day string) (start timestamp.Millis, ok bool) {
	at, err := time.ParseInLocation(dayLayout, day, s.local())
	if err != nil {
		return 0, false
	}
	s.each(timestamp.Millis(at.UnixMilli()), func(next timestamp.Millis) bool {
		if s.day(next) == day {
			start, ok = next, true
		}
		return !ok && s.day(next) < day
	})
	return start, ok
}

// lastEnd is a time after which the event has no occurrence; nil when it repeats without an end.
func (s *series) lastEnd() *timestamp.Millis {
	end := s.end
	if s.repeat != nil {
		if s.repeat.Until == nil {
			return nil
		}
		until, err := time.ParseInLocation(dayLayout, *s.repeat.Until, s.local())
		if err != nil {
			return nil
		}
		end = timestamp.Millis(until.AddDate(0, 0, 1).UnixMilli()) + s.end - s.start
	}
	return &end
}

// reminderOf is when the reminder of an occurrence is due. That of an all-day event has a clock time in its zone, also
// on a day the clocks change.
func (s *series) reminderOf(start timestamp.Millis, minutes int64) timestamp.Millis {
	if s.allDay && s.zone != nil {
		day := start.Time()
		return timestamp.Millis(time.Date(day.Year(), day.Month(), day.Day(), 0, -int(minutes), 0, 0, s.zone).UnixMilli())
	}
	return start - timestamp.Millis(minutes*60_000)
}

// nextReminder is the first reminder after a time, with the start of its occurrence; nil when there is none.
func (s *series) nextReminder(after timestamp.Millis, minutes int64) (at, start *timestamp.Millis) {
	// Two days of slack cover the zones, and a reminder that comes after the start of a day.
	s.each(after+timestamp.Millis(minutes*60_000)-2*dayMs, func(next timestamp.Millis) bool {
		if due := s.reminderOf(next, minutes); due > after {
			at, start = &due, &next
		}
		return at == nil
	})
	return at, start
}

// check validates a repeat and adds the weekday of the start to its days.
func (r Repeat) check(s *series) (*Repeat, error) {
	if !slices.Contains([]string{"day", "week", "month", "year"}, r.Every) || r.Interval < 0 || r.Interval > 99 {
		return nil, invalid("repeat")
	}
	r.Interval = max(r.Interval, 1)
	first := isoWeekday(s.start.Time().In(s.local()))
	if r.Every != "week" {
		r.Days = []int{}
	} else {
		days := append(slices.Clone(r.Days), first)
		slices.Sort(days)
		r.Days = slices.Compact(days)
		if r.Days[0] < 1 || r.Days[len(r.Days)-1] > 7 {
			return nil, invalid("repeat")
		}
	}
	if r.Until != nil {
		if _, err := time.Parse(dayLayout, *r.Until); err != nil || *r.Until < s.day(s.start) {
			return nil, invalid("repeat")
		}
	}
	return &r, nil
}
