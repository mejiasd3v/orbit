package mailroutes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/coollabsio/orbit/server/internal/httpx"
	"github.com/coollabsio/orbit/server/internal/instance"
	"github.com/coollabsio/orbit/server/internal/mailstore"
	"github.com/coollabsio/orbit/server/internal/platform/db"
	"github.com/coollabsio/orbit/server/internal/session"
	"github.com/coollabsio/orbit/server/internal/testdb"
)

// The public booking routes need no session, answer like an unknown page while mail is off, and are limited for each
// client; the host's routes need a session.
func TestPublicBookingRoutes(t *testing.T) {
	testdb.EachBackend(t, func(t *testing.T, database *db.Database) {
		router := httpx.NewRouter()
		Register(router, &State{Auth: session.NewAuthenticator(database, session.SecureCookies()),
			Mail: mailstore.NewStore(database, nil, [32]byte{1}), Instance: instance.NewStore(database)})
		workspace := testdb.Workspace(t, database, testdb.User(t, database, "owner@example.com"), "Orbit")
		call := func(method, path, body string) *httptest.ResponseRecorder {
			request := httptest.NewRequest(method, path, strings.NewReader(body))
			request.Header.Set("Content-Type", "application/json")
			recorder := httptest.NewRecorder()
			router.ServeHTTP(recorder, request)
			return recorder
		}
		if got := call("GET", "/api/v1/workspaces/"+workspace.String()+"/mail/bookings", ""); got.Code != http.StatusUnauthorized {
			t.Errorf("the host's bookings without a session: %d", got.Code)
		}
		for _, enabled := range []int64{0, 1} {
			if _, err := database.Pool().ExecContext(context.Background(),
				"UPDATE instance_settings SET mail_enabled = $1 WHERE id = 1", enabled); err != nil {
				t.Fatal(err)
			}
			for _, path := range []string{"/api/v1/book/unknown", "/api/v1/booking/unknown"} {
				if got := call("GET", path, ""); got.Code != http.StatusNotFound ||
					got.Header().Get("Cache-Control") != "private, no-store" {
					t.Errorf("mail %d, %s: %d %v", enabled, path, got.Code, got.Header())
				}
			}
		}
		var last *httptest.ResponseRecorder
		for range mailstore.BookingWriteMinuteLimit*2 + 1 { // the minute may change once on the way
			last = call("POST", "/api/v1/booking/unknown/cancel", "{}")
		}
		if last.Code != http.StatusTooManyRequests || last.Header().Get("Retry-After") != "60" {
			t.Errorf("over the limit: %d %v", last.Code, last.Header())
		}
	})
}
