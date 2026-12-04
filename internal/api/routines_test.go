package api

import (
	"bytes"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

const routinesTok = "test-token"

func TestRoutinesCRUDUnreadAndRunNow(t *testing.T) {
	s, st := newRoutinesTestServer(t)
	h := s.Handler()

	cwd := t.TempDir()
	created := doJSON[store.Routine](t, h, http.MethodPost, "/api/routines", routinesTok,
		fmt.Sprintf(`{"cwd":%q,"prompt":"check PRs","interval_secs":3600,"title":"PRs","agent":"kin"}`, cwd), http.StatusCreated)
	if created.ID == "" || created.Title != "PRs" {
		t.Fatalf("created=%+v", created)
	}
	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/routines", routinesTok, nil), http.StatusOK)

	patched := doJSON[store.Routine](t, h, http.MethodPatch, "/api/routines/"+created.ID, routinesTok, `{"enabled":false}`, http.StatusOK)
	if patched.Enabled {
		t.Fatal("expected disabled")
	}
	run := doJSON[store.Task](t, h, http.MethodPost, "/api/routines/"+created.ID+"/run-now", routinesTok, nil, http.StatusCreated)
	if run.RoutineID != created.ID {
		t.Fatalf("run routine_id=%q", run.RoutineID)
	}
	awaitTaskStatus(t, s, run.ID, "succeeded")
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/routines/mark-all-read", routinesTok, nil), http.StatusOK)

	// Mark-read clears unread count and explicitly serializes routine_unread:false.
	seedTask(t, st, "task-unread", func(tk *store.Task) {
		tk.Agent, tk.RoutineID, tk.RoutineUnread, tk.RoutineNoteworthy, tk.RoutineTLDR = "kin", created.ID, true, true, "hi"
	})
	if c := doJSON[struct{ Count int }](t, h, http.MethodGet, "/api/routines/unread-count", routinesTok, nil, http.StatusOK); c.Count != 1 {
		t.Fatalf("unread=%d", c.Count)
	}
	readRec := doHTTP(t, h, http.MethodPost, "/api/routines/runs/task-unread/read", routinesTok, nil)
	mustStatus(t, readRec, http.StatusOK)
	if !bytes.Contains(readRec.Body.Bytes(), []byte(`"routine_unread":false`)) || mustJSON[store.Task](t, readRec).RoutineUnread {
		t.Fatalf("mark-read=%s", readRec.Body.String())
	}
	if c := doJSON[struct{ Count int }](t, h, http.MethodGet, "/api/routines/unread-count", routinesTok, nil, http.StatusOK); c.Count != 0 {
		t.Fatalf("unread after=%d", c.Count)
	}

	mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/routines/"+created.ID, routinesTok, nil), http.StatusNoContent)
}

func TestRoutineRecurrencePreviewCreateAndPatch(t *testing.T) {
	s, _ := newRoutinesTestServer(t)
	h := s.Handler()
	shanghai, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}

	// Daily wall-clock rule & agreement with preview.
	hour := (time.Now().In(shanghai).Hour() + 6) % 24
	daily := `{"kind":"daily","hour":` + strconv.Itoa(hour) + `,"minute":0,"time_zone":"Asia/Shanghai"}`
	createdDaily := doJSON[store.Routine](t, h, http.MethodPost, "/api/routines", routinesTok,
		`{"cwd":"/tmp/p","prompt":"standup","recurrence":`+strconv.Quote(daily)+`}`, http.StatusCreated)
	previewDaily := doJSON[struct {
		NextDueAt int64 `json:"next_due_at"`
	}](t, h, http.MethodPost, "/api/routines/preview", routinesTok, `{"recurrence":`+strconv.Quote(daily)+`}`, http.StatusOK)
	nextDaily := time.UnixMilli(createdDaily.NextDueAt).In(shanghai)
	if createdDaily.Recurrence != daily || createdDaily.IntervalSecs != 86400 ||
		previewDaily.NextDueAt != createdDaily.NextDueAt ||
		nextDaily.Hour() != hour || nextDaily.Minute() != 0 || !nextDaily.After(time.Now().Add(-time.Minute)) {
		t.Fatalf("daily=%+v preview=%+v next=%v", createdDaily, previewDaily, nextDaily)
	}

	// Step rule (every 6 hours).
	step := `{"kind":"hours","every":6,"time_zone":"Asia/Shanghai"}`
	createdStep := doJSON[store.Routine](t, h, http.MethodPost, "/api/routines", routinesTok,
		`{"cwd":"/tmp/p","prompt":"sweep","recurrence":`+strconv.Quote(step)+`}`, http.StatusCreated)
	previewStep := doJSON[struct {
		NextDueAt int64 `json:"next_due_at"`
	}](t, h, http.MethodPost, "/api/routines/preview", routinesTok, `{"recurrence":`+strconv.Quote(step)+`}`, http.StatusOK)
	nextStep := time.UnixMilli(createdStep.NextDueAt).In(shanghai)
	if createdStep.IntervalSecs != 6*3600 || previewStep.NextDueAt != createdStep.NextDueAt ||
		nextStep.Minute() != 0 || nextStep.Second() != 0 || nextStep.Hour()%6 != 0 || !nextStep.After(time.Now()) {
		t.Fatalf("step=%+v next=%v", createdStep, nextStep)
	}

	// Invalid / unfireable rules rejected on both preview and create.
	past := strconv.FormatInt(time.Now().Add(-time.Hour).UnixMilli(), 10)
	for _, body := range []string{
		`{"recurrence":"{\"kind\":\"minutes\",\"every\":7}"}`,
		`{}`,
		`{`,
		`{"recurrence":"{\"kind\":\"once\",\"at\":` + past + `}"}`,
	} {
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/routines/preview", routinesTok, body), http.StatusBadRequest)
	}
	for _, bad := range []string{
		`{"cwd":"/tmp/p","prompt":"s","recurrence":"{\"kind\":\"minutes\",\"every\":7}"}`,
		`{"cwd":"/tmp/p","prompt":"s","recurrence":"{\"kind\":\"weekly\"}"}`,
		`{"cwd":"/tmp/p","prompt":"s","recurrence":"{\"kind\":\"once\",\"at\":` + past + `}"}`,
	} {
		rec := doHTTP(t, h, http.MethodPost, "/api/routines", routinesTok, bad)
		mustStatus(t, rec, http.StatusBadRequest)
		if !strings.Contains(rec.Body.String(), "recurrence") {
			t.Fatalf("missing recurrence in %s", rec.Body.String())
		}
	}

	// Patch moves next run onto weekly rule and clearing recurrence hands back to interval.
	base := doJSON[store.Routine](t, h, http.MethodPost, "/api/routines", routinesTok,
		`{"cwd":"/tmp/p","prompt":"check","interval_secs":3600}`, http.StatusCreated)
	weekly := `{"kind":"weekly","hour":8,"minute":0,"weekdays":[1],"time_zone":"Asia/Shanghai"}`
	moved := doJSON[store.Routine](t, h, http.MethodPatch, "/api/routines/"+base.ID, routinesTok,
		`{"recurrence":`+strconv.Quote(weekly)+`}`, http.StatusOK)
	nextMon := time.UnixMilli(moved.NextDueAt).In(shanghai)
	if nextMon.Weekday() != time.Monday || nextMon.Hour() != 8 {
		t.Fatalf("weekly next=%v", nextMon)
	}
	cleared := doJSON[store.Routine](t, h, http.MethodPatch, "/api/routines/"+base.ID, routinesTok, `{"recurrence":""}`, http.StatusOK)
	if cleared.Recurrence != "" || cleared.NextDueAt > time.Now().Add(2*time.Hour).UnixMilli() {
		t.Fatalf("cleared=%+v", cleared)
	}
}

func TestPatchRoutineProjectModelAndMode(t *testing.T) {
	s, _ := newRoutinesTestServer(t)
	h := s.Handler()
	dirA, dirB := registerProject(t, s, "p-a"), registerProject(t, s, "p-b")

	// Project follows cwd, stays on title edit, clears on unmatched cwd, explicit project_id wins, blank cwd 400.
	r := doJSON[store.Routine](t, h, http.MethodPost, "/api/routines", routinesTok,
		`{"cwd":`+strconv.Quote(dirA)+`,"prompt":"report","interval_secs":3600,"agent":"kin","model":" claude-sonnet-5-5 "}`, http.StatusCreated)
	if r.ProjectID != "p-a" || r.Model != "claude-sonnet-5-5" || r.ConversationMode != store.ConversationContinue {
		t.Fatalf("created=%+v", r)
	}
	for _, tc := range []struct {
		body, wantProj, wantModel, wantMode string
	}{
		{`{"cwd":` + strconv.Quote(dirB) + `}`, "p-b", "claude-sonnet-5-5", store.ConversationContinue},
		{`{"title":"renamed","model":" claude-opus-5-5 "}`, "p-b", "claude-opus-5-5", store.ConversationContinue},
		{`{"title":"renamed2"}`, "p-b", "claude-opus-5-5", store.ConversationContinue},
		{`{"cwd":` + strconv.Quote(t.TempDir()) + `}`, "", "claude-opus-5-5", store.ConversationContinue},
		{`{"cwd":` + strconv.Quote(dirA) + `,"project_id":"p-b","model":""}`, "p-b", "", store.ConversationContinue},
		{`{"cwd":` + strconv.Quote(dirA) + `,"conversation_mode":"fresh"}`, "p-b", "", store.ConversationFresh},
	} {
		got := doJSON[store.Routine](t, h, http.MethodPatch, "/api/routines/"+r.ID, routinesTok, tc.body, http.StatusOK)
		if got.ProjectID != tc.wantProj || got.Model != tc.wantModel || got.ConversationMode != tc.wantMode {
			t.Fatalf("patch %s -> proj=%q model=%q mode=%q", tc.body, got.ProjectID, got.Model, got.ConversationMode)
		}
	}
	mustStatus(t, doHTTP(t, h, http.MethodPatch, "/api/routines/"+r.ID, routinesTok, `{"cwd":"   "}`), http.StatusBadRequest)
	mustStatus(t, doHTTP(t, h, http.MethodPatch, "/api/routines/"+r.ID, routinesTok, `{"conversation_mode":"sometimes"}`), http.StatusBadRequest)
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/routines", routinesTok, `{"cwd":"/tmp/p","prompt":"x","interval_secs":60,"conversation_mode":"fres"}`), http.StatusBadRequest)
}

func TestRoutinesListingFiltersSummaryAndFeedBound(t *testing.T) {
	t.Run("list summary array vs page and filters", func(t *testing.T) {
		s, st := newRoutinesTestServer(t)
		h := s.Handler()
		now := time.Now().UnixMilli()
		for i, r := range []store.Routine{
			{ID: "alpha-failed", Cwd: "/work/alpha", LastOutcome: "failed", Prompt: "read log"},
			{ID: "alpha-ok", Cwd: "/work/alpha", LastOutcome: "succeeded", Prompt: "ok"},
			{ID: "beta-failed", Cwd: "/work/beta", LastOutcome: "failed", Prompt: "fail"},
			{ID: "beta-never", Cwd: "/work/beta", Prompt: "never"},
		} {
			r.Agent, r.IntervalSecs, r.Enabled, r.NextDueAt, r.CreatedAt, r.Title = "kin", 60, true, now, now+int64(i), "Sweep"
			if err := st.InsertRoutine(t.Context(), r); err != nil {
				t.Fatal(err)
			}
		}

		// Legacy array preserves prompts; page/search/runs strip prompts.
		for _, q := range []string{"", "?q=", "?routine_id="} {
			rows := doJSON[[]store.Routine](t, h, http.MethodGet, "/api/routines"+q, routinesTok, nil, http.StatusOK)
			if len(rows) != 4 || rows[3].Prompt != "read log" {
				t.Fatalf("legacy %s = %+v", q, rows)
			}
		}
		seedTask(t, st, "t-r1", func(tk *store.Task) { tk.RoutineID = "alpha-ok"; tk.CreatedAt = now })
		seedTask(t, st, "t-r2", func(tk *store.Task) { tk.RoutineID = "beta-failed"; tk.CreatedAt = now + 1 })
		for _, tc := range []struct {
			query   string
			want    []string
			wantRun string
		}{
			{"?page=1&cwd=%2Fwork%2Falpha", []string{"alpha-ok", "alpha-failed"}, ""},
			{"?page=1&outcome=failed", []string{"beta-failed", "alpha-failed"}, ""},
			{"?page=1&outcome=nonsense", []string{"beta-never", "beta-failed", "alpha-ok", "alpha-failed"}, ""},
			{"?q=sweep", []string{"beta-never", "beta-failed", "alpha-ok", "alpha-failed"}, ""},
			{"?runs=1&routine_id=alpha-ok", []string{"beta-never", "beta-failed", "alpha-ok", "alpha-failed"}, "t-r1"},
		} {
			page := doJSON[struct {
				Routines []store.Routine `json:"routines"`
				Runs     []store.Task    `json:"runs"`
			}](t, h, http.MethodGet, "/api/routines"+tc.query, routinesTok, nil, http.StatusOK)
			got := make([]string, len(page.Routines))
			for i, r := range page.Routines {
				got[i] = r.ID
				if r.Prompt != "" {
					t.Fatalf("page %s leaked prompt", tc.query)
				}
			}
			if !slices.Equal(got, tc.want) || (tc.wantRun != "" && (len(page.Runs) != 1 || page.Runs[0].ID != tc.wantRun)) {
				t.Fatalf("query %s got=%v want=%v runs=%+v", tc.query, got, tc.want, page.Runs)
			}
		}

		// Tasks filtered by routine_id.
		if one := doJSON[[]store.Task](t, h, http.MethodGet, "/api/tasks?routine_id=alpha-ok", routinesTok, nil, http.StatusOK); len(one) != 1 || one[0].ID != "t-r1" {
			t.Fatalf("routine_id=alpha-ok -> %+v", one)
		}
		if all := doJSON[[]store.Task](t, h, http.MethodGet, "/api/tasks?routine_id=*", routinesTok, nil, http.StatusOK); len(all) != 2 {
			t.Fatalf("routine_id=* -> %d", len(all))
		}
		if none := doJSON[[]store.Task](t, h, http.MethodGet, "/api/tasks?routine_id=missing", routinesTok, nil, http.StatusOK); len(none) != 0 {
			t.Fatalf("routine_id=missing -> %+v", none)
		}
	})

	t.Run("runs feed fits relay bound while detail keeps prompt", func(t *testing.T) {
		s, st := newRoutinesTestServer(t)
		h := s.Handler()
		now := time.Now().UnixMilli()
		if err := st.InsertRoutine(t.Context(), store.Routine{
			ID: "r-sweep", Cwd: "/tmp", Agent: "kin", Prompt: "p", IntervalSecs: 3600, Enabled: true, NextDueAt: now, CreatedAt: now, Title: "Sweep",
		}); err != nil {
			t.Fatal(err)
		}
		brief := strings.Repeat("read the log and fix what it records\n", 400)
		const runs = 80
		for i := range runs {
			seedTask(t, st, fmt.Sprintf("t-run-%03d", i), func(tk *store.Task) {
				tk.Title, tk.Agent, tk.Prompt, tk.CreatedAt = "Sweep", "kin", brief, now+int64(i)
				tk.RoutineID, tk.RoutineTLDR = "r-sweep", "fixed one thing"
			})
		}
		rec := doHTTP(t, h, http.MethodGet, "/api/routines?runs=1&runs_limit=80", routinesTok, nil)
		mustStatus(t, rec, http.StatusOK)
		if rec.Body.Len() > worker.MaxRoutineResponse {
			t.Fatalf("feed %d bytes > %d", rec.Body.Len(), worker.MaxRoutineResponse)
		}
		page := mustJSON[struct{ Runs []store.Task }](t, rec)
		if len(page.Runs) != runs {
			t.Fatalf("runs=%d", len(page.Runs))
		}
		for _, run := range page.Runs {
			if run.Prompt != "" || run.Title != "Sweep" || run.RoutineTLDR != "fixed one thing" {
				t.Fatalf("bad feed run: %+v", run)
			}
		}
		detail := doJSON[store.Task](t, h, http.MethodGet, "/api/tasks/t-run-000", routinesTok, nil, http.StatusOK)
		if detail.Prompt != brief {
			t.Fatalf("detail prompt len=%d want %d", len(detail.Prompt), len(brief))
		}
	})
}
