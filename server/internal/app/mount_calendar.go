package app

import "github.com/coollabsio/orbit/server/internal/calendar"

func init() {
	register(func(m *Mount) error {
		store := calendar.NewStore(m.DB)
		calendar.Register(m.Router, m.Auth, store)
		m.Service("calendar reminders", store.RunReminders)
		return nil
	})
}
