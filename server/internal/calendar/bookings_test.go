package calendar

import (
	"testing"

	"github.com/coollabsio/orbit/server/internal/platform/id"
)

func TestBusy(t *testing.T) {
	eachBackend(t, func(f *fixture) {
		team, err := f.store.CreateCalendar(f.ctx, f.workspace, f.ann, "Team", "#ff0000", "request", f.now)
		if err != nil {
			f.t.Fatal(err)
		}
		f.create(f.ann, "own", "2027-01-05T09:00:00Z", "2027-01-05T10:00:00Z", nil)
		f.create(f.bob, "shared, not hers", "2027-01-05T11:00:00Z", "2027-01-05T12:00:00Z", func(i *Input) { i.CalendarID = &team.ID })
		declined := f.create(f.bob, "declined", "2027-01-05T13:00:00Z", "2027-01-05T14:00:00Z", func(i *Input) { i.PeopleIDs = &[]id.ID{f.ann} })
		f.create(f.bob, "invited", "2027-01-05T15:00:00Z", "2027-01-05T16:00:00Z", func(i *Input) { i.PeopleIDs = &[]id.ID{f.ann} })
		f.create(f.ann, "birthday", "2027-01-05T00:00:00Z", "2027-01-06T00:00:00Z", func(i *Input) { allDay := true; i.AllDay = &allDay })
		if _, err := f.store.Respond(f.ctx, f.workspace, f.ann, declined.ID, "declined", "request", f.now); err != nil {
			f.t.Fatal(err)
		}
		spans := func() string {
			spans, err := Busy(f.ctx, f.database.Pool(), f.workspace, f.ann, at("2027-01-05T00:00:00Z"), at("2027-01-08T00:00:00Z"))
			if err != nil {
				f.t.Fatal(err)
			}
			text := ""
			for _, span := range spans {
				text += span.Start.Time().Format("02T15:04") + "-" + span.End.Time().Format("02T15:04 ")
			}
			return text
		}
		if got := spans(); got != "05T09:00-05T10:00 05T15:00-05T16:00 " {
			f.t.Errorf("busy: %q", got)
		}
		// A day off in Tokyo is midnight to midnight there.
		f.create(f.ann, "off", "2027-01-07T00:00:00Z", "2027-01-08T00:00:00Z", func(i *Input) {
			allDay, busy, zone := true, true, "Asia/Tokyo"
			i.AllDay, i.Busy, i.Timezone = &allDay, &busy, &zone
		})
		if got := spans(); got != "05T09:00-05T10:00 05T15:00-05T16:00 06T15:00-07T15:00 " {
			f.t.Errorf("busy with a day off: %q", got)
		}
	})
}
