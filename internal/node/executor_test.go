package node

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

func testDispatch(cwd string) worker.Dispatch {
	return worker.Dispatch{TurnID: "turn-1", TaskID: "task-1", Agent: "claude-code", Cwd: cwd, Prompt: "fix the failing test"}
}

func newTestExec(t *testing.T, agent adapter.Adapter, withSender bool) (*Executor, string, *testConn) {
	t.Helper()
	work := t.TempDir()
	exec := &Executor{Runners: mixedRunners{"claude-code": agent}, Roots: []string{work}}
	conn := newTestConn("device-1")
	if withSender {
		exec.SetSender(conn.Send)
	}
	return exec, work, conn
}

func sendDispatch(t *testing.T, exec *Executor, d worker.Dispatch) {
	t.Helper()
	if err := exec.Handle(context.Background(), mustFrame(t, "turn.dispatch", d)); err != nil {
		t.Fatal(err)
	}
}

func sendCancel(t *testing.T, exec *Executor, turnID string) {
	t.Helper()
	if err := exec.Handle(context.Background(), mustFrame(t, "turn.cancel", worker.TurnCancel{TurnID: turnID, Reason: "hub canceled"})); err != nil {
		t.Fatal(err)
	}
}

func awaitFinish(t *testing.T, conn *testConn, turnID string) worker.TurnFinish {
	t.Helper()
	var out worker.TurnFinish
	waitFor(t, "turn.finish "+turnID, func() bool {
		for _, f := range framesOfKind(conn.sent(), "turn.finish") {
			if fin := mustDecode[worker.TurnFinish](t, f); fin.TurnID == turnID {
				out = fin
				return true
			}
		}
		return false
	})
	return out
}

func firstResume(t *testing.T, frames []worker.Frame) worker.TurnResume {
	t.Helper()
	rs := framesOfKind(frames, "turn.resume")
	if len(rs) == 0 {
		t.Fatalf("no turn.resume in %+v", frames)
	}
	return mustDecode[worker.TurnResume](t, rs[0])
}

type noApprovalAgent struct{ *fakeAgent }

func (noApprovalAgent) AutoApprovesAll(mode string) bool {
	m := adapter.NormalizePermissionMode(mode)
	return m == adapter.PermissionAcceptEdits || m == adapter.PermissionYOLO
}

type gatedRunners struct {
	gate  chan struct{}
	agent *fakeAgent
}

func (r gatedRunners) Runnable(ctx context.Context, _ string) (adapter.Adapter, error) {
	select {
	case <-r.gate:
		return r.agent, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func TestExecutorRunsTurnAndStreamsEvents(t *testing.T) {
	agent := &fakeAgent{events: []adapter.Event{
		{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s-1"}`)},
		{Type: "message", Payload: json.RawMessage(`{"text":"working"}`)},
		{Type: "result", Payload: json.RawMessage(`{"is_error":false}`)},
	}}
	exec, work, conn := newTestExec(t, agent, true)
	sendDispatch(t, exec, testDispatch(work))
	if fin := awaitFinish(t, conn, "turn-1"); fin.Status != worker.TurnOK {
		t.Fatalf("finish = %+v", fin)
	}
	frames := conn.sent()
	if len(frames) < 2 || frames[0].Kind != "turn.resume" || frames[1].Kind != "turn.started" ||
		len(mustDecode[worker.TurnResume](t, frames[0]).TurnIDs) != 0 ||
		mustDecode[worker.TurnStarted](t, frames[1]).TurnID != "turn-1" {
		t.Fatalf("unexpected header frames: %+v", frames)
	}
	var kinds []string
	for _, f := range framesOfKind(frames, "turn.event") {
		ev := mustDecode[worker.TurnEvent](t, f)
		decoded, err := decodeEvent(ev.Event)
		if err != nil || ev.Seq != len(kinds)+1 {
			t.Fatalf("ev=%+v seq=%d err=%v", ev, len(kinds)+1, err)
		}
		kinds = append(kinds, decoded.Type)
	}
	spec := agent.lastSpec(t)
	if strings.Join(kinds, ",") != "task_started,message,result" ||
		spec.Prompt != "fix the failing test" || spec.Cwd != work || spec.Agent != "claude-code" || spec.ProviderCfg != nil || spec.Execution.ID != "turn-1" {
		t.Fatalf("kinds=%v spec=%+v", kinds, spec)
	}
}

func TestExecutorDispatchValidationAndPermissions(t *testing.T) {
	work := t.TempDir()
	outside := filepath.Join(t.TempDir(), "elsewhere")
	_ = os.MkdirAll(outside, 0o755)

	for _, tc := range []struct {
		name, agentID, cwd, mode, wantStatus, wantErr, wantMode string
		wrap                                                    func(*fakeAgent) adapter.Adapter
		allowYOLO                                               bool
		wantStarts                                              int
	}{
		{"outside roots", "claude-code", outside, "", worker.TurnError, "not a directory this machine works in", "", nil, false, 0},
		{"missing agent", "codex", work, "", worker.TurnError, "not installed", "", nil, false, 0},
		{"yolo refused", "claude-code", work, "yolo", worker.TurnError, "--allow-yolo", "", nil, false, 0},
		{"yolo allowed", "claude-code", work, "yolo", worker.TurnOK, "", adapter.PermissionYOLO, nil, true, 1},
		{"auto-approve accept_edits refused", "opencode", work, adapter.PermissionAcceptEdits, worker.TurnError, "--allow-yolo", "", func(a *fakeAgent) adapter.Adapter { return noApprovalAgent{a} }, false, 0},
		{"prompting accept_edits allowed", "opencode", work, adapter.PermissionAcceptEdits, worker.TurnOK, "", adapter.PermissionAcceptEdits, nil, false, 1},
		{"auto-approve accept_edits allowed", "opencode", work, adapter.PermissionAcceptEdits, worker.TurnOK, "", adapter.PermissionAcceptEdits, func(a *fakeAgent) adapter.Adapter { return noApprovalAgent{a} }, true, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			agent := &fakeAgent{events: []adapter.Event{{Type: "result", Payload: json.RawMessage(`{"is_error":false}`)}}}
			r := mixedRunners{}
			if tc.agentID != "codex" {
				if tc.wrap != nil {
					r[tc.agentID] = tc.wrap(agent)
				} else {
					r[tc.agentID] = agent
				}
			}
			exec := &Executor{Runners: r, Roots: []string{work}, AllowYOLO: tc.allowYOLO}
			conn := newTestConn("device-1")
			exec.SetSender(conn.Send)
			d := testDispatch(tc.cwd)
			d.Agent, d.PermissionMode = tc.agentID, tc.mode
			sendDispatch(t, exec, d)
			fin := awaitFinish(t, conn, "turn-1")
			if fin.Status != tc.wantStatus || (tc.wantErr != "" && !strings.Contains(fin.Error, tc.wantErr)) ||
				agent.startCount() != tc.wantStarts || (tc.wantMode != "" && agent.lastSpec(t).PermissionMode != tc.wantMode) {
				t.Fatalf("fin=%+v starts=%d", fin, agent.startCount())
			}
		})
	}
}

func TestAllowedCwd(t *testing.T) {
	root := t.TempDir()
	inside := filepath.Join(root, "checkout")
	_ = os.MkdirAll(inside, 0o755)
	elsewhere := t.TempDir()
	link := filepath.Join(root, "escape")
	if err := os.Symlink(elsewhere, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	outsideLink := filepath.Join(elsewhere, "back")
	_ = os.Symlink(link, outsideLink)

	exec := &Executor{Roots: []string{root}}
	for _, tc := range []struct {
		name, cwd string
		want      bool
	}{
		{"root", root, true}, {"child", inside, true}, {"empty single root", "", true},
		{"sibling prefix", root + "-elsewhere", false}, {"parent", filepath.Dir(root), false},
		{"unrelated", os.TempDir(), false}, {"relative escape", filepath.Join(root, "..", ".."), false},
		{"bare relative", "checkout", false}, {"nonexistent", filepath.Join(root, "gone"), false},
		{"symlink escape", link, false}, {"nested symlink escape", outsideLink, false},
	} {
		if got := exec.allowedCwd(tc.cwd); got != tc.want {
			t.Fatalf("%s: allowedCwd(%q) = %v, want %v", tc.name, tc.cwd, got, tc.want)
		}
	}
	if (&Executor{}).allowedCwd(os.TempDir()) || (&Executor{Roots: []string{"/a", "/b"}}).allowedCwd("") || !(&Executor{Roots: []string{link}}).allowedCwd(elsewhere) {
		t.Fatal("failed root-edge allowedCwd check")
	}
}

func TestExecutorCancelDuplicateAttachmentsAndNoSender(t *testing.T) {
	// Cancel running + ignore duplicate.
	agent := &fakeAgent{block: true}
	exec, work, conn := newTestExec(t, agent, true)
	sendDispatch(t, exec, testDispatch(work))
	waitFor(t, "running", func() bool { return agent.startCount() == 1 && len(exec.Running()) == 1 })
	sendDispatch(t, exec, testDispatch(work))
	if agent.startCount() != 1 || !slices.Equal(exec.Running(), []string{"turn-1"}) {
		t.Fatalf("duplicate disturbed running turn")
	}
	sendCancel(t, exec, "turn-1")
	if fin := awaitFinish(t, conn, "turn-1"); fin.Status != worker.TurnCanceled {
		t.Fatalf("finish = %+v", fin)
	}
	waitFor(t, "untracked", func() bool { return len(exec.Running()) == 0 })

	// Cancel concurrent with gated dispatch.
	gate := make(chan struct{})
	var mu sync.Mutex
	var warned []string
	gExec := &Executor{
		Runners: gatedRunners{gate: gate, agent: &fakeAgent{block: true}},
		Roots:   []string{work},
		Warn:    func(f string, a ...any) { mu.Lock(); warned = append(warned, fmt.Sprintf(f, a...)); mu.Unlock() },
	}
	gExec.SetSender(newTestConn("device-1").Send)
	sendDispatch(t, gExec, testDispatch(work))
	sendCancel(t, gExec, "turn-1")
	mu.Lock()
	nw := len(warned)
	mu.Unlock()
	if nw != 0 {
		t.Fatalf("warnings = %v", warned)
	}
	close(gate)
	waitFor(t, "gated stop", func() bool { return len(gExec.Running()) == 0 })

	// Dispatch without sender does not block.
	noSendExec, w2, _ := newTestExec(t, &fakeAgent{}, false)
	done := make(chan struct{})
	go func() { defer close(done); sendDispatch(t, noSendExec, testDispatch(w2)) }()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("dispatch without sender blocked")
	}

	// Attachments: fetched when fetcher present, prompt unchanged when nil.
	for _, withFetcher := range []bool{true, false} {
		aAgent := &fakeAgent{}
		aExec, aWork, aConn := newTestExec(t, aAgent, true)
		if withFetcher {
			up := newUploadServer(t, "device-token")
			up.put("ab12.png", []byte("png-bytes"))
			aExec.Attachments = newFetcher(t, up)
		}
		d := testDispatch(aWork)
		d.Prompt = "what is this?\n\nAttached image:\n- shot.png: /hub/uploads/ab12.png"
		d.Attachments = []worker.Attachment{{Path: "/hub/uploads/ab12.png", Stored: "ab12.png"}}
		sendDispatch(t, aExec, d)
		if fin := awaitFinish(t, aConn, "turn-1"); fin.Status != worker.TurnOK {
			t.Fatalf("finish = %+v", fin)
		}
		got := aAgent.lastSpec(t).Prompt
		if withFetcher {
			local := filepath.Join(aExec.Attachments.dir, "task-1", "ab12.png")
			if !strings.Contains(got, local) || strings.Contains(got, "/hub/uploads/ab12.png") {
				t.Fatalf("rewritten prompt = %q", got)
			}
		} else if got != d.Prompt {
			t.Fatalf("prompt = %q, want %q", got, d.Prompt)
		}
	}
}

func TestExecutorReconnectOutboxAndReplay(t *testing.T) {
	t.Run("resumes running turn on late sender", func(t *testing.T) {
		agent := &fakeAgent{block: true}
		exec, work, conn := newTestExec(t, agent, false)
		sendDispatch(t, exec, testDispatch(work))
		waitFor(t, "running", func() bool { return agent.startCount() == 1 && len(exec.Running()) == 1 })

		exec.SetSender(conn.Send)
		frames := conn.sent()
		if len(frames) < 2 || frames[0].Kind != "turn.resume" || frames[1].Kind != "turn.started" || !slices.Equal(firstResume(t, frames).TurnIDs, []string{"turn-1"}) {
			t.Fatalf("frames = %+v", frames)
		}
		sendCancel(t, exec, "turn-1")
		if fin := awaitFinish(t, conn, "turn-1"); fin.Status != worker.TurnCanceled {
			t.Fatalf("finish = %+v", fin)
		}
	})

	t.Run("holds finished turn until sender attaches", func(t *testing.T) {
		agent := &fakeAgent{
			events: []adapter.Event{
				{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s-1"}`)},
				{Type: "message", Payload: json.RawMessage(`{"text":"working"}`)},
				{Type: "result", Payload: json.RawMessage(`{"is_error":false}`)},
			},
			finished: make(chan struct{}),
		}
		exec, work, conn := newTestExec(t, agent, false)
		sendDispatch(t, exec, testDispatch(work))
		<-agent.finished
		waitFor(t, "finished", func() bool { return len(exec.Running()) == 0 })

		exec.SetSender(conn.Send)
		frames := conn.sent()
		if !slices.Equal(firstResume(t, frames).TurnIDs, []string{"turn-1"}) {
			t.Fatalf("resume = %+v", firstResume(t, frames))
		}
		var kinds []string
		var seqs []int
		for _, f := range frames[1:] {
			kinds = append(kinds, f.Kind)
			if f.Kind == "turn.event" {
				seqs = append(seqs, mustDecode[worker.TurnEvent](t, f).Seq)
			}
		}
		if strings.Join(kinds, ",") != "turn.started,turn.event,turn.event,turn.event,turn.finish" || !slices.Equal(seqs, []int{1, 2, 3}) ||
			mustDecode[worker.TurnFinish](t, frames[len(frames)-1]).Status != worker.TurnOK {
			t.Fatalf("held frames kinds=%v seqs=%v", kinds, seqs)
		}
	})

	t.Run("replays burst tail on reconnect", func(t *testing.T) {
		const nEvents = 40
		events := make([]adapter.Event, nEvents)
		for i := range events {
			events[i] = adapter.Event{Type: "message", Payload: json.RawMessage(`{"text":"x"}`)}
		}
		exec, work, c1 := newTestExec(t, &fakeAgent{events: events}, true)
		sendDispatch(t, exec, testDispatch(work))
		if fin := awaitFinish(t, c1, "turn-1"); fin.Status != worker.TurnOK {
			t.Fatalf("finish = %+v", fin)
		}

		exec.SetSender(nil)
		c2 := newTestConn("device-1")
		exec.SetSender(c2.Send)
		frames := c2.sent()
		if !slices.Equal(firstResume(t, frames).TurnIDs, []string{"turn-1"}) {
			t.Fatalf("resume = %+v", firstResume(t, frames))
		}
		var seqs []int
		for _, f := range frames[1:] {
			switch f.Kind {
			case "turn.started", "turn.finish":
			case "turn.event":
				seqs = append(seqs, mustDecode[worker.TurnEvent](t, f).Seq)
			default:
				t.Fatalf("unexpected frame %s", f.Kind)
			}
		}
		if len(seqs) != nEvents || seqs[0] != 1 || seqs[len(seqs)-1] != nEvents ||
			frames[1].Kind != "turn.started" || frames[len(frames)-1].Kind != "turn.finish" {
			t.Fatalf("bad replay: len=%d first=%s last=%s", len(seqs), frames[1].Kind, frames[len(frames)-1].Kind)
		}
	})

	t.Run("stops turn on outbox overflow", func(t *testing.T) {
		agent := &fakeAgent{
			events:   []adapter.Event{{Type: "message", Payload: json.RawMessage(`{"text":"1"}`)}, {Type: "message", Payload: json.RawMessage(`{"text":"2"}`)}, {Type: "message", Payload: json.RawMessage(`{"text":"3"}`)}},
			finished: make(chan struct{}),
		}
		exec, work, conn := newTestExec(t, agent, false)
		exec.OutboxLimit = 1
		sendDispatch(t, exec, testDispatch(work))
		<-agent.finished
		waitFor(t, "overflow ended", func() bool { return len(exec.Running()) == 0 })

		exec.SetSender(conn.Send)
		frames := conn.sent()
		if len(frames) != 2 || frames[0].Kind != "turn.resume" || frames[1].Kind != "turn.finish" {
			t.Fatalf("frames = %+v", frames)
		}
		if fin := mustDecode[worker.TurnFinish](t, frames[1]); fin.Status != worker.TurnError || !strings.Contains(fin.Error, "fell behind") {
			t.Fatalf("finish = %+v", fin)
		}
	})

	t.Run("bounds resume to MaxResumeTurns", func(t *testing.T) {
		exec, work, conn := newTestExec(t, &fakeAgent{block: true}, false)
		t.Cleanup(func() {
			exec.Stop()
			waitFor(t, "all stopped", func() bool { return len(exec.Running()) == 0 })
		})
		total := worker.MaxResumeTurns + 5
		for i := 0; i < total; i++ {
			d := testDispatch(work)
			d.TurnID = fmt.Sprintf("turn-%03d", i)
			sendDispatch(t, exec, d)
		}
		waitFor(t, "all running", func() bool { return len(exec.Running()) == total })

		exec.SetSender(conn.Send)
		resume := firstResume(t, conn.sent())
		if err := resume.Validate(); err != nil || len(resume.TurnIDs) != worker.MaxResumeTurns || resume.TurnIDs[0] != "turn-000" {
			t.Fatalf("resume=%+v err=%v", resume.TurnIDs, err)
		}
	})
}

func TestExecutorHubCancelDropsTurnFromResumeAndTables(t *testing.T) {
	// Finished turn disappears from resume after hub cancel.
	exec, work, c1 := newTestExec(t, &fakeAgent{events: []adapter.Event{{Type: "message", Payload: json.RawMessage(`{"text":"one"}`)}}}, true)
	sendDispatch(t, exec, testDispatch(work))
	if fin := awaitFinish(t, c1, "turn-1"); fin.Status != worker.TurnOK {
		t.Fatalf("finish = %+v", fin)
	}
	c2 := newTestConn("device-1")
	exec.SetSender(c2.Send)
	if !slices.Contains(firstResume(t, c2.sent()).TurnIDs, "turn-1") {
		t.Fatal("finished turn missing before cancel")
	}
	sendCancel(t, exec, "turn-1")
	c3 := newTestConn("device-1")
	exec.SetSender(c3.Send)
	if slices.Contains(firstResume(t, c3.sent()).TurnIDs, "turn-1") {
		t.Fatal("canceled finished turn stayed in resume")
	}

	// Running turn (live or disconnected) disappears from resume and clears all internal tables.
	for _, drop := range []bool{false, true} {
		re, rw, rc := newTestExec(t, &fakeAgent{block: true}, true)
		sendDispatch(t, re, testDispatch(rw))
		waitFor(t, "running", func() bool { return len(re.Running()) == 1 })
		if drop {
			re.SetSender(nil)
		}
		sendCancel(t, re, "turn-1")
		probe := newTestConn("device-1")
		re.SetSender(probe.Send)
		if slices.Contains(firstResume(t, probe.sent()).TurnIDs, "turn-1") {
			t.Fatalf("canceled running turn stayed in resume (drop=%v)", drop)
		}
		waitFor(t, "tables cleared", func() bool {
			re.mu.Lock()
			running := len(re.running)
			re.mu.Unlock()
			re.sendMu.Lock()
			outbox, refused, recent := len(re.outbox), len(re.refused), len(re.recent)
			re.sendMu.Unlock()
			_ = rc
			return running == 0 && outbox == 0 && refused == 0 && recent == 0
		})
	}

	// Overflowed aborted turn is forgotten on hub cancel.
	oa := &fakeAgent{events: []adapter.Event{{Type: "message", Payload: json.RawMessage(`{"text":"1"}`)}, {Type: "message", Payload: json.RawMessage(`{"text":"2"}`)}}, finished: make(chan struct{})}
	oe, ow, oc := newTestExec(t, oa, false)
	oe.OutboxLimit = 1
	sendDispatch(t, oe, testDispatch(ow))
	<-oa.finished
	waitFor(t, "overflow ended", func() bool { return len(oe.Running()) == 0 })
	sendCancel(t, oe, "turn-1")
	oe.SetSender(oc.Send)
	if frames := oc.sent(); len(frames) != 1 || len(firstResume(t, frames).TurnIDs) != 0 {
		t.Fatalf("frames after cancel of aborted turn = %+v", frames)
	}
}
