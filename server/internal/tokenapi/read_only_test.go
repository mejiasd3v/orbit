package tokenapi

import (
	"context"
	"errors"
	"testing"

	"github.com/coollabsio/orbit/server/internal/apitokens"
	"github.com/coollabsio/orbit/server/internal/hooks"
	"github.com/coollabsio/orbit/server/internal/platform/id"
)

func TestAReadOnlyWorkspaceTakesNoCalendarChanges(t *testing.T) {
	before := hooks.WriteAccess
	t.Cleanup(func() { hooks.WriteAccess = before })
	hooks.WriteAccess = func(context.Context, id.ID) (hooks.WorkspaceAccess, error) { return hooks.AccessReadOnly, nil }
	principal := &apitokens.Principal{Scopes: []apitokens.Scope{apitokens.CalendarWrite}}
	api := &TokenApi{}
	if _, err := api.Authorize(context.Background(), principal, apitokens.CalendarWrite, "r"); !errors.Is(err, ErrReadOnly) {
		t.Errorf("a change: %v", err)
	}
	if _, err := api.Authorize(context.Background(), principal, apitokens.CalendarRead, "r"); err != nil {
		t.Errorf("a read: %v", err)
	}
}
