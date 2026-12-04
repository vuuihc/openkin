package node

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func TestResponderRoutines(t *testing.T) {
	r, conn := responderOn(t, t.TempDir())

	// Missing caller is refused.
	if reason := refusePut(t, r, conn, worker.QueryRoutines, worker.RoutinesParams{Method: "GET", Path: "/api/routines"}); !strings.Contains(reason, "routine") {
		t.Fatalf("no caller = %q", reason)
	}

	// Outside /api/routines subtree is refused before calling handler.
	var called atomic.Bool
	var got worker.RoutinesParams
	r.Routines = func(_ context.Context, asked worker.RoutinesParams) (RoutineAnswer, error) {
		called.Store(true)
		got = asked
		return RoutineAnswer{Status: 201, ContentType: "application/json", Body: []byte(`{"id":"r-1"}`)}, nil
	}
	if reason := refusePut(t, r, conn, worker.QueryRoutines, worker.RoutinesParams{Method: "GET", Path: "/api/tasks"}); !strings.Contains(reason, "/api/routines") || called.Load() {
		t.Fatalf("outside subtree = %q called=%v", reason, called.Load())
	}

	// Valid request forwards method, path, body, and relays answer.
	ans := putInto[worker.RoutinesResult](t, r, conn, worker.QueryRoutines, worker.RoutinesParams{
		Method: "POST", Path: "/api/routines?page=1", Body: []byte(`{"title":"relayed"}`),
	})
	if ans.Status != 201 || ans.ContentType != "application/json" || string(ans.Body) != `{"id":"r-1"}` ||
		got.Method != "POST" || got.Path != "/api/routines?page=1" || string(got.Body) != `{"title":"relayed"}` {
		t.Fatalf("ans=%+v got=%+v", ans, got)
	}

	// Oversized answer is refused.
	r.Routines = func(context.Context, worker.RoutinesParams) (RoutineAnswer, error) {
		return RoutineAnswer{Status: 200, Body: make([]byte, worker.MaxRoutineResponse+1)}, nil
	}
	if reason := refusePut(t, r, conn, worker.QueryRoutines, worker.RoutinesParams{Method: "GET", Path: "/api/routines"}); !strings.Contains(reason, "over the") {
		t.Fatalf("oversized = %q", reason)
	}
}
