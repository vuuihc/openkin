package node

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func TestLocalRoutineCaller(t *testing.T) {
	var called atomic.Bool
	var oversz atomic.Bool
	var seen struct{ method, path, auth, contentType, body string }
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called.Store(true)
		if oversz.Load() {
			_, _ = w.Write(make([]byte, worker.MaxRoutineResponse+1))
			return
		}
		body, _ := io.ReadAll(r.Body)
		seen.method, seen.path, seen.auth, seen.contentType, seen.body =
			r.Method, r.URL.RequestURI(), r.Header.Get("Authorization"), r.Header.Get("Content-Type"), string(body)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"id":"r-1"}`))
	}))
	defer srv.Close()

	call := LocalRoutineCaller(srv.URL+"/", func() string { return "master-token" })

	// Path outside /api/routines rejected locally without hitting server.
	if _, err := call(context.Background(), worker.RoutinesParams{Method: "GET", Path: "/api/tasks"}); err == nil || called.Load() {
		t.Fatalf("outside path reached server=%v err=%v", called.Load(), err)
	}

	ans, err := call(context.Background(), worker.RoutinesParams{
		Method: "POST", Path: "/api/routines?page=1", Body: []byte(`{"title":"t"}`),
	})
	if err != nil || seen.method != http.MethodPost || seen.path != "/api/routines?page=1" ||
		seen.auth != "Bearer master-token" || seen.contentType != "application/json" || seen.body != `{"title":"t"}` ||
		ans.Status != http.StatusCreated || ans.ContentType != "application/json; charset=utf-8" || string(ans.Body) != `{"id":"r-1"}` {
		t.Fatalf("err=%v seen=%+v ans=%+v", err, seen, ans)
	}

	oversz.Store(true)
	if _, err := call(context.Background(), worker.RoutinesParams{Method: "GET", Path: "/api/routines"}); err == nil || !strings.Contains(err.Error(), "over the") {
		t.Fatalf("oversized err = %v", err)
	}
}
