package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

type routineCall struct {
	method, path, body string
}

func dialRoutineMachine(t *testing.T, s *Server, conns *node.Connections, master string, responder *node.Responder) string {
	t.Helper()
	hub := httptest.NewServer(s.Handler())
	t.Cleanup(hub.Close)
	tok, id := pairDevice(t, s.Handler(), master)
	runResponder(t, hub.URL, tok, responder)
	awaitConnected(t, conns, id)
	return id
}

func TestRoutineRelayContracts(t *testing.T) {
	t.Run("relays method path body and strips only device param", func(t *testing.T) {
		s, master, conns := machinesServer(t)
		calls := make(chan routineCall, 4)
		deviceID := dialRoutineMachine(t, s, conns, master, &node.Responder{
			Roots: []string{t.TempDir()},
			Routines: func(_ context.Context, asked worker.RoutinesParams) (node.RoutineAnswer, error) {
				calls <- routineCall{asked.Method, asked.Path, string(asked.Body)}
				status := http.StatusOK
				body := `{"routines":[]}`
				if asked.Method == http.MethodPost {
					status = http.StatusCreated
					body = `{"id":"r-9"}`
				}
				return node.RoutineAnswer{Status: status, ContentType: "application/json", Body: []byte(body)}, nil
			},
		})
		h := s.Handler()
		rec := doHTTP(t, h, http.MethodPost, "/api/routines?device="+deviceID, master, `{"title":"relayed"}`)
		mustStatus(t, rec, http.StatusCreated)
		if rec.Header().Get("Content-Type") != "application/json" || rec.Body.String() != `{"id":"r-9"}` {
			t.Fatalf("relayed=%s (%s)", rec.Body.String(), rec.Header().Get("Content-Type"))
		}
		if c := <-calls; c.method != http.MethodPost || c.path != "/api/routines" || c.body != `{"title":"relayed"}` {
			t.Fatalf("call=%+v", c)
		}

		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/routines?device="+deviceID+"&page=1&runs=1&runs_limit=7", master, nil), http.StatusOK)
		if c := <-calls; c.path != "/api/routines?page=1&runs=1&runs_limit=7" {
			t.Fatalf("stripped path=%q", c.path)
		}
	})

	t.Run("local desktop stays local and failure statuses map cleanly", func(t *testing.T) {
		s, master, conns := machinesServer(t)
		s.DesktopID = "desktop-1"
		h := s.Handler()
		local := doHTTP(t, h, http.MethodGet, "/api/routines?page=1&device=desktop-1", master, nil)
		mustStatus(t, local, http.StatusOK)
		if !strings.Contains(local.Body.String(), `"routines":[]`) {
			t.Fatalf("local=%s", local.Body.String())
		}

		// Offline -> 409; no Routines caller -> 501; machine 401 -> 502; oversized body -> 413 without reaching machine.
		_, offID := pairDevice(t, h, master)
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/routines?device="+offID, master, nil), http.StatusConflict)

		noCapID := dialRoutineMachine(t, s, conns, master, &node.Responder{Roots: []string{t.TempDir()}})
		rec501 := doHTTP(t, h, http.MethodGet, "/api/routines?device="+noCapID, master, nil)
		mustStatus(t, rec501, http.StatusNotImplemented)
		if !strings.Contains(rec501.Body.String(), "routine") {
			t.Fatalf("501=%s", rec501.Body.String())
		}

		calls := make(chan routineCall, 2)
		authFailID := dialRoutineMachine(t, s, conns, master, &node.Responder{
			Roots: []string{t.TempDir()},
			Routines: func(_ context.Context, asked worker.RoutinesParams) (node.RoutineAnswer, error) {
				calls <- routineCall{asked.Method, asked.Path, string(asked.Body)}
				return node.RoutineAnswer{Status: http.StatusUnauthorized, ContentType: "application/json", Body: []byte(`{"error":"bad token"}`)}, nil
			},
		})
		rec502 := doHTTP(t, h, http.MethodGet, "/api/routines?device="+authFailID, master, nil)
		mustStatus(t, rec502, http.StatusBadGateway)
		if !strings.Contains(rec502.Body.String(), "bad token") {
			t.Fatalf("502=%s", rec502.Body.String())
		}
		<-calls
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/routines?device="+authFailID, master,
			`{"prompt":"`+strings.Repeat("x", worker.MaxRoutineBody)+`"}`), http.StatusRequestEntityTooLarge)
		select {
		case c := <-calls:
			t.Fatalf("oversized reached machine: %+v", c)
		case <-time.After(80 * time.Millisecond):
		}
	})
}

func TestRoutinePhoneReadSurvivesRunsAndDefinitionsOverTheFrame(t *testing.T) {
	machine, machineStore := newRoutinesTestServer(t)
	machine.DesktopID = "desktop-<desktop-id>"
	machineHTTP := httptest.NewServer(machine.Handler())
	defer machineHTTP.Close()

	longPrompt := strings.Repeat("stored prompt ", 12000/14)
	if err := machineStore.InsertRoutine(t.Context(), store.Routine{
		ID: "r-large", Title: "Large", Cwd: t.TempDir(), Agent: "kin", Prompt: longPrompt, IntervalSecs: 3600, Enabled: true,
	}); err != nil {
		t.Fatal(err)
	}
	for i := range 80 {
		seedTask(t, machineStore, fmt.Sprintf("01ARZ3NDEKTSV4RRFFQ69G5F%02d", i+1), func(tk *store.Task) {
			tk.Title, tk.Agent, tk.Prompt, tk.CreatedAt = "Long prompt retained", "kin", longPrompt, int64(i+1)
			tk.RoutineID, tk.RoutineTLDR = "r-large", "A bounded summary"
		})
	}

	hub, master, conns := machinesServer(t)
	deviceID := dialRoutineMachine(t, hub, conns, master, &node.Responder{
		Roots:    []string{t.TempDir()},
		Routines: node.LocalRoutineCaller(machineHTTP.URL, func() string { return "test-token" }),
	})
	h := hub.Handler()

	type page struct {
		Routines   []store.Routine `json:"routines"`
		Runs       []store.Task    `json:"runs"`
		NextCursor string          `json:"runs_next_cursor"`
		HasMore    bool            `json:"runs_has_more"`
	}
	readPage := func(q string) (page, int) {
		rec := doHTTP(t, h, http.MethodGet, "/api/routines?device="+deviceID+"&"+q, master, nil)
		mustStatus(t, rec, http.StatusOK)
		return mustJSON[page](t, rec), rec.Body.Len()
	}

	if _, n := readPage("runs=1&runs_limit=80"); n > worker.MaxRoutineResponse {
		t.Fatalf("legacy feed %d > %d", n, worker.MaxRoutineResponse)
	}
	first, n1 := readPage("limit=30&page=1&runs=1&runs_limit=30")
	if n1 > worker.MaxRoutineResponse || len(first.Routines) != 1 || first.Routines[0].Prompt != "" ||
		len(first.Runs) != 30 || !first.HasMore || first.NextCursor != first.Runs[29].ID {
		t.Fatalf("first=%+v bytes=%d", first, n1)
	}
	for _, run := range first.Runs {
		if run.Prompt != "" || run.Dispatch != nil || run.Title != "Long prompt retained" || run.RoutineTLDR == "" {
			t.Fatalf("bad run=%+v", run)
		}
	}
	own, nOwn := readPage("page=1&limit=1&runs=1&runs_limit=10&routine_id=missing")
	if nOwn > worker.MaxRoutineResponse || len(own.Runs) != 0 || len(own.Routines) != 1 || own.Routines[0].Prompt != "" {
		t.Fatalf("own=%+v bytes=%d", own, nOwn)
	}
	second, _ := readPage("limit=30&page=1&runs=1&runs_limit=30&runs_cursor=" + first.NextCursor)
	if len(second.Runs) != 30 || second.Runs[0].ID == first.Runs[0].ID {
		t.Fatalf("second=%+v", second.Runs)
	}

	// 128 KiB prompt survives list summary, detail read, and patch edit; oversized patch -> 413; unbounded raw list -> 501 without affecting schedule.
	huge := strings.Repeat("x", 128<<10)
	if err := machineStore.InsertRoutine(t.Context(), store.Routine{
		ID: "r-huge", Title: "Complete", Cwd: t.TempDir(), Agent: "kin", Prompt: huge, IntervalSecs: 3600, Enabled: true,
	}); err != nil {
		t.Fatal(err)
	}
	if _, n := readPage("limit=30&page=1&runs=1&runs_limit=30"); n > worker.MaxRoutineResponse {
		t.Fatalf("list with huge routine %d bytes", n)
	}
	if got := doJSON[store.Routine](t, h, http.MethodGet, "/api/routines/r-huge?device="+deviceID, master, nil, http.StatusOK); got.Prompt != huge {
		t.Fatalf("detail prompt len=%d want %d", len(got.Prompt), len(huge))
	}
	changed := huge + " edited"
	body, _ := json.Marshal(map[string]string{"prompt": changed})
	if got := doJSON[store.Routine](t, h, http.MethodPatch, "/api/routines/r-huge?device="+deviceID, master, body, http.StatusOK); got.Prompt != changed {
		t.Fatalf("patched prompt len=%d", len(got.Prompt))
	}
	tooLarge, _ := json.Marshal(map[string]string{"prompt": strings.Repeat("x", worker.MaxRoutineBody)})
	mustStatus(t, doHTTP(t, h, http.MethodPatch, "/api/routines/r-huge?device="+deviceID, master, tooLarge), http.StatusRequestEntityTooLarge)

	for i := range 7 {
		_ = machineStore.InsertRoutine(t.Context(), store.Routine{
			ID: fmt.Sprintf("r-raw-%d", i), Title: "Raw", Cwd: t.TempDir(), Agent: "kin", Prompt: huge, IntervalSecs: 3600, Enabled: true,
		})
	}
	unbounded := doHTTP(t, h, http.MethodGet, "/api/routines?device="+deviceID, master, nil)
	mustStatus(t, unbounded, http.StatusNotImplemented)
	if !strings.Contains(unbounded.Body.String(), "over the") {
		t.Fatalf("unbounded=%s", unbounded.Body.String())
	}
	if st, err := machineStore.GetRoutine(t.Context(), "r-huge"); err != nil || !st.Enabled || st.NextDueAt <= 0 {
		t.Fatalf("schedule changed: %+v err=%v", st, err)
	}
}
