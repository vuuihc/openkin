package node

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

type askOutcome struct {
	result worker.QueryResult
	err    error
}

func askAsync(ctx context.Context, q *Queries, sender Sender, method string, params any) <-chan askOutcome {
	out := make(chan askOutcome, 1)
	go func() {
		res, err := q.Ask(ctx, sender, method, params)
		out <- askOutcome{res, err}
	}()
	return out
}

func awaitQuestions(t *testing.T, conn *testConn, n int) []worker.Query {
	t.Helper()
	var out []worker.Query
	waitFor(t, "queries on wire", func() bool {
		fs := framesOfKind(conn.sent(), "query")
		if len(fs) < n {
			return false
		}
		out = make([]worker.Query, len(fs))
		for i, f := range fs {
			out[i] = mustDecode[worker.Query](t, f)
		}
		return true
	})
	return out
}

func TestQueriesAskRouteAndConcurrency(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	t.Run("answer and refusal", func(t *testing.T) {
		q := NewQueries()
		conn := newTestConn("device-1")

		waiting := askAsync(ctx, q, conn, worker.QueryListDirs, worker.ListDirsParams{Path: "/code"})
		sent := awaitQuestions(t, conn, 1)
		var params worker.ListDirsParams
		if err := json.Unmarshal(sent[0].Params, &params); err != nil || sent[0].Method != worker.QueryListDirs || params.Path != "/code" {
			t.Fatalf("sent = %+v", sent[0])
		}
		ans, err := worker.Answer(sent[0].ID, worker.ListDirsResult{Path: "/code", Entries: []string{"kin"}})
		if err != nil {
			t.Fatal(err)
		}
		if err := q.Route(ctx, conn, mustFrame(t, "query.result", ans)); err != nil {
			t.Fatal(err)
		}
		got := <-waiting
		var listed worker.ListDirsResult
		if got.err != nil || got.result.Into(&listed) != nil || listed.Path != "/code" || len(listed.Entries) != 1 || q.Pending() != 0 {
			t.Fatalf("got=%+v listed=%+v pending=%d", got, listed, q.Pending())
		}

		// Machine refusal returns as QueryResult.Error without Ask error.
		waitingRefusal := askAsync(ctx, q, conn, worker.QueryListDirs, worker.ListDirsParams{Path: "/etc"})
		sent = awaitQuestions(t, conn, 2)
		ref, err := worker.Refuse(sent[1].ID, errors.New("/etc is not a directory this machine works in"))
		if err != nil {
			t.Fatal(err)
		}
		if err := q.Route(ctx, conn, mustFrame(t, "query.result", ref)); err != nil {
			t.Fatal(err)
		}
		if gotRef := <-waitingRefusal; gotRef.err != nil || gotRef.result.Error == "" {
			t.Fatalf("refusal = %+v", gotRef)
		}
	})

	t.Run("concurrent out-of-order answers", func(t *testing.T) {
		q := NewQueries()
		conn := newTestConn("device-parallel")
		first := askAsync(ctx, q, conn, worker.QueryListDirs, worker.ListDirsParams{Path: "/first"})
		second := askAsync(ctx, q, conn, worker.QueryListDirs, worker.ListDirsParams{Path: "/second"})
		sent := awaitQuestions(t, conn, 2)

		idByPath := map[string]string{}
		for _, question := range sent {
			var p worker.ListDirsParams
			_ = json.Unmarshal(question.Params, &p)
			idByPath[p.Path] = question.ID
		}
		for _, path := range []string{"/second", "/first"} {
			ans, err := worker.Answer(idByPath[path], worker.ListDirsResult{Path: path})
			if err != nil {
				t.Fatal(err)
			}
			if err := q.Route(ctx, conn, mustFrame(t, "query.result", ans)); err != nil {
				t.Fatal(err)
			}
		}
		for _, tc := range []struct {
			path string
			ch   <-chan askOutcome
		}{{"/first", first}, {"/second", second}} {
			got := <-tc.ch
			var listed worker.ListDirsResult
			if got.err != nil || got.result.Into(&listed) != nil || listed.Path != tc.path {
				t.Fatalf("%s got=%+v listed=%+v", tc.path, got, listed)
			}
		}
	})
}

func TestQueriesAbandonTimeoutAndErrors(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	t.Run("abandon ends only gone connections questions", func(t *testing.T) {
		q := NewQueries()
		q.Timeout = func(string) time.Duration { return time.Minute }
		gone, stays := newTestConn("device-1"), newTestConn("device-1")
		first := askAsync(ctx, q, gone, worker.QueryListDirs, worker.ListDirsParams{Path: "/a"})
		second := askAsync(ctx, q, stays, worker.QueryListDirs, worker.ListDirsParams{Path: "/b"})
		awaitQuestions(t, gone, 1)
		sentStays := awaitQuestions(t, stays, 1)

		abandoned := q.Abandon(gone)
		if len(abandoned) != 1 {
			t.Fatalf("abandoned = %v", abandoned)
		}
		if got := <-first; got.err == nil || !strings.Contains(got.err.Error(), "ended") {
			t.Fatalf("gone = %+v", got)
		}

		ans, _ := worker.Answer(sentStays[0].ID, worker.ListDirsResult{Path: "/b"})
		if err := q.Route(ctx, stays, mustFrame(t, "query.result", ans)); err != nil {
			t.Fatal(err)
		}
		if got := <-second; got.err != nil || q.Pending() != 0 {
			t.Fatalf("stays=%+v pending=%d", got, q.Pending())
		}
	})

	t.Run("timeout, write failure, and stray answer", func(t *testing.T) {
		q := NewQueries()
		q.Timeout = func(string) time.Duration { return 20 * time.Millisecond }
		conn := newTestConn("device-silent")
		got := <-askAsync(ctx, q, conn, worker.QueryListDirs, worker.ListDirsParams{Path: "/code"})
		if got.err == nil || !strings.Contains(got.err.Error(), worker.QueryListDirs) || !strings.Contains(got.err.Error(), "20ms") || q.Pending() != 0 {
			t.Fatalf("timeout got=%+v pending=%d", got, q.Pending())
		}

		unwritable := newTestConn("device-unwritable")
		unwritable.sendErr = errors.New("socket gone")
		if _, err := q.Ask(ctx, unwritable, worker.QueryListDirs, worker.ListDirsParams{Path: "/code"}); err == nil || q.Pending() != 0 {
			t.Fatalf("failed write: err=%v pending=%d", err, q.Pending())
		}

		stray, _ := worker.Answer("q-999", worker.ListDirsResult{Path: "/code"})
		if err := q.Route(ctx, conn, mustFrame(t, "query.result", stray)); err == nil || !strings.Contains(err.Error(), "q-999") {
			t.Fatalf("stray route err = %v", err)
		}
	})
}

func TestQueryTimeoutsAndWorstPublishFrame(t *testing.T) {
	listing := queryTimeout(worker.QueryListDirs)
	clone := queryTimeout(worker.QueryRepoPrepare)
	if publish := queryTimeout(worker.QueryPRPublish); publish <= 30*time.Second || publish >= clone {
		t.Fatalf("publish timeout = %s, want (30s, %s)", publish, clone)
	}
	if d := queryTimeout(worker.QueryPRObserve); d != 15*time.Second {
		t.Fatalf("PRObserve timeout = %s, want 15s", d)
	}
	for _, m := range []string{worker.QueryAgentSessions, worker.QueryAgentHistory} {
		if d := queryTimeout(m); d <= listing || d >= clone {
			t.Fatalf("%s timeout = %s, want (%s, %s)", m, d, listing, clone)
		}
	}

	const worst = "<"
	params := worker.PRPublishParams{
		Path:  "/" + strings.Repeat(worst, worker.MaxCwd-1),
		Title: strings.Repeat(worst, worker.MaxPRTitle),
		Body:  strings.Repeat(worst, worker.MaxPRBody),
	}
	if err := params.Validate(); err != nil {
		t.Fatal(err)
	}
	raw, err := encodeParams(params)
	if err != nil {
		t.Fatal(err)
	}
	frame := mustFrame(t, "query", worker.Query{ID: "q-1", Method: worker.QueryPRPublish, Params: raw})
	if len(frame.Data) > worker.MaxFrameBytes {
		t.Fatalf("publish frame %d > %d", len(frame.Data), worker.MaxFrameBytes)
	}
}
