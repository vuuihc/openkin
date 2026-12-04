package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/node"
)

type apiTaskReader struct {
	task, events           node.RoutineAnswer
	eventsSeq, eventsLimit int
	eventsID               string
}

func (r *apiTaskReader) Task(context.Context, string) (node.RoutineAnswer, error) { return r.task, nil }
func (r *apiTaskReader) TaskEvents(_ context.Context, id string, sinceSeq, limit int) (node.RoutineAnswer, error) {
	r.eventsID, r.eventsSeq, r.eventsLimit = id, sinceSeq, limit
	return r.events, nil
}

func TestMachineDirs(t *testing.T) {
	t.Run("remote machine dirs and refusal", func(t *testing.T) {
		root := treeOf(t)
		s, h, master, deviceID := hubWith(t, nil, nil, root)
		listed := doJSON[struct {
			Path    string   `json:"path"`
			Parent  string   `json:"parent"`
			Roots   []string `json:"roots"`
			Entries []string `json:"entries"`
		}](t, h, http.MethodGet, "/api/machines/"+deviceID+"/dirs?path="+root, master, nil, http.StatusOK)
		if listed.Path != root || strings.Join(listed.Entries, ",") != "kin,notes" || len(listed.Roots) != 1 || listed.Roots[0] != root {
			t.Fatalf("listed = %+v", listed)
		}
		bad := doHTTP(t, h, http.MethodGet, "/api/machines/"+deviceID+"/dirs?path="+t.TempDir(), master, nil)
		mustStatus(t, bad, http.StatusBadRequest)
		if !strings.Contains(bad.Body.String(), "works in") {
			t.Fatalf("refusal = %s", bad.Body.String())
		}
		_ = s
	})

	t.Run("local spellings, offline, unknown, relative, and guest", func(t *testing.T) {
		s, master, _ := machinesServer(t)
		root := treeOf(t)
		s.LocalMachine = &node.Responder{Roots: []string{root}}
		s.DesktopID = "desktop-1"
		h := s.Handler()

		for _, dev := range []string{"self", "desktop-1"} {
			listed := doJSON[struct{ Entries []string }](t, h, http.MethodGet, "/api/machines/"+dev+"/dirs?path="+root, master, nil, http.StatusOK)
			if strings.Join(listed.Entries, ",") != "kin,notes" {
				t.Fatalf("%s entries=%v", dev, listed.Entries)
			}
		}

		tok, offID := pairDevice(t, h, master)
		started := time.Now()
		offRec := doHTTP(t, h, http.MethodGet, "/api/machines/"+offID+"/dirs?path="+t.TempDir(), tok, nil)
		mustStatus(t, offRec, http.StatusConflict)
		if !strings.Contains(offRec.Body.String(), "not connected") || time.Since(started) > 5*time.Second {
			t.Fatalf("offline = %s in %s", offRec.Body.String(), time.Since(started))
		}

		unk := doHTTP(t, h, http.MethodGet, "/api/machines/device-nobody/dirs?path="+t.TempDir(), master, nil)
		mustStatus(t, unk, http.StatusBadRequest)
		if !strings.Contains(unk.Body.String(), "unknown device") {
			t.Fatalf("unknown = %s", unk.Body.String())
		}
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/machines/self/dirs?path=code/kin", master, nil), http.StatusBadRequest)

		guestSession(t, s)
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/machines/self/dirs", "", nil, func(r *http.Request) {
			r.AddCookie(guestCookie())
		}), http.StatusForbidden)
	})

	t.Run("query failure error mapping", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			err  error
			want int
		}{
			{"offline", fmt.Errorf("list dirs: %w: node-x", node.ErrOffline), http.StatusConflict},
			{"timeout", fmt.Errorf("%w: q-3", errNoAnswer), http.StatusGatewayTimeout},
			{"no channel", errNoMachineChannel, http.StatusServiceUnavailable},
			{"bad request", errors.New("there is no /srv/app on this machine"), http.StatusBadRequest},
		} {
			rec := httptest.NewRecorder()
			writeMachineQueryError(rec, tc.err)
			mustStatus(t, rec, tc.want)
		}
	})
}

func TestMachineTasksProxy(t *testing.T) {
	reader := &apiTaskReader{
		task:   node.RoutineAnswer{Status: http.StatusOK, ContentType: "application/json", Body: []byte(`{"id":"t-1","status":"succeeded"}`)},
		events: node.RoutineAnswer{Status: http.StatusOK, ContentType: "application/json", Body: []byte(`[{"seq":8,"type":"message"}]`)},
	}
	s, h, master, deviceID := hubWith(t, nil, func(r *node.Responder) { r.Tasks = reader }, t.TempDir())

	rec := doHTTP(t, h, http.MethodGet, "/api/machines/"+deviceID+"/tasks/t-1", master, nil)
	mustStatus(t, rec, http.StatusOK)
	if rec.Header().Get("Content-Type") != "application/json" || rec.Body.String() != `{"id":"t-1","status":"succeeded"}` {
		t.Fatalf("task = %s (%s)", rec.Body.String(), rec.Header().Get("Content-Type"))
	}

	evRec := doHTTP(t, h, http.MethodGet, "/api/machines/"+deviceID+"/tasks/t-1/events?since_seq=7&limit=2", master, nil)
	mustStatus(t, evRec, http.StatusOK)
	if evRec.Body.String() != `[{"seq":8,"type":"message"}]` || reader.eventsID != "t-1" || reader.eventsSeq != 7 || reader.eventsLimit != 2 {
		t.Fatalf("events=%s reader=%+v", evRec.Body.String(), reader)
	}

	reader.task = node.RoutineAnswer{Status: http.StatusNotFound, Body: []byte(`{"error":"not found"}`)}
	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/machines/"+deviceID+"/tasks/gone", master, nil), http.StatusNotFound)

	for _, tc := range []struct{ path, says string }{
		{"/api/machines/self/tasks/..%2Fevents", "path segment"},
		{"/api/machines/self/tasks/t-1/events?since_seq=-1", ""},
		{"/api/machines/self/tasks/t-1/events?limit=-1", ""},
	} {
		bad := doHTTP(t, h, http.MethodGet, tc.path, master, nil)
		mustStatus(t, bad, http.StatusBadRequest)
		if tc.says != "" && !strings.Contains(bad.Body.String(), tc.says) {
			t.Fatalf("bad %s = %s", tc.path, bad.Body.String())
		}
	}
	_ = s
}
