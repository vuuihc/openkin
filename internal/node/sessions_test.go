package node

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/agent"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

type fakeCatalog struct {
	ids      []string
	sessions map[string][]agent.SessionInfo
	failWith map[string]error
	page     agent.HistoryPage
	asked    agent.HistoryQuery
}

func (c *fakeCatalog) IDs() []string { return c.ids }

func (c *fakeCatalog) ListSessions(_ context.Context, agentID string, _ agent.SessionQuery) ([]agent.SessionInfo, error) {
	if err := c.failWith[agentID]; err != nil {
		return nil, err
	}
	sessions, ok := c.sessions[agentID]
	if !ok {
		return nil, errors.New("no such provider")
	}
	return sessions, nil
}

func (c *fakeCatalog) ReadSessionHistory(_ context.Context, agentID, ref string, q agent.HistoryQuery) (agent.HistoryPage, error) {
	c.asked = q
	if agentID == "" || ref == "" {
		return agent.HistoryPage{}, errors.New("which session?")
	}
	return c.page, nil
}

func testSession(ref, title string, at time.Time) agent.SessionInfo {
	return agent.SessionInfo{
		AgentID:      "claude-code",
		ExternalRef:  ref,
		Title:        title,
		Cwd:          "/Users/someone/project",
		Status:       "idle",
		Capabilities: []agent.Capability{agent.CapabilitySessionList, agent.CapabilitySessionAttach},
		CreatedAt:    at,
		UpdatedAt:    at.Add(time.Minute),
	}
}

func TestSessionsCatalogAndClipping(t *testing.T) {
	// Missing catalog reports clear errors for both queries.
	emptyR := &Responder{}
	if res := emptyR.answer(context.Background(), "q1", worker.QueryAgentSessions, nil); !strings.Contains(res.Error, "does not list") {
		t.Fatalf("sessions without catalog = %+v", res)
	}
	if res := emptyR.answer(context.Background(), "q2", worker.QueryAgentHistory, json.RawMessage(`{"agent":"claude-code","ref":"ref-1"}`)); res.Error == "" {
		t.Fatalf("history without catalog = %+v", res)
	}

	// Unavailable catalog is skipped when listing all, reported when named explicitly.
	now := time.Now()
	r := &Responder{Sessions: &fakeCatalog{
		ids: []string{"claude-code", "codex", "some-task-runner"},
		sessions: map[string][]agent.SessionInfo{
			"claude-code": {testSession("ref-1", "one", now)},
			"codex":       {testSession("ref-2", "two", now)},
		},
		failWith: map[string]error{"some-task-runner": agent.ErrSessionCatalogUnavailable},
	}}
	all, err := r.sessions(context.Background(), worker.AgentSessionsParams{})
	if err != nil || len(all.Sessions) != 2 || len(all.Errors) != 0 || all.Truncated {
		t.Fatalf("all = %+v (%v)", all, err)
	}
	named, err := r.sessions(context.Background(), worker.AgentSessionsParams{Agent: "some-task-runner"})
	if err != nil || named.Errors["some-task-runner"] == "" || len(named.Sessions) != 0 {
		t.Fatalf("named = %+v (%v)", named, err)
	}

	// Zero times travel as zero, and oversized session fields are clipped cleanly.
	zero := testSession("ref-1", "one", time.Time{})
	zero.CreatedAt, zero.UpdatedAt = time.Time{}, time.Time{}
	if w := wireAgentSession(zero); w.CreatedAt != 0 || w.UpdatedAt != 0 {
		t.Fatalf("zero times = %d/%d", w.CreatedAt, w.UpdatedAt)
	}
	long := strings.Repeat("x", 8<<10)
	row := testSession(long, strings.Repeat("深", 8<<10), now)
	row.Cwd, row.SourceURI, row.Status, row.SourceCursor, row.ContentDigest = long, long, long, long, long
	rClip := &Responder{Sessions: &fakeCatalog{ids: []string{"claude-code"}, sessions: map[string][]agent.SessionInfo{"claude-code": {row}}}}
	clipped, err := rClip.sessions(context.Background(), worker.AgentSessionsParams{})
	if err != nil || len(clipped.Sessions) != 1 {
		t.Fatalf("clipped = %+v (%v)", clipped, err)
	}
	got := clipped.Sessions[0]
	for name, val := range map[string]string{
		"external_ref": got.ExternalRef, "cwd": got.Cwd, "status": got.Status,
		"source_cursor": got.SourceCursor, "content_digest": got.ContentDigest,
	} {
		if len(val) > maxCwd {
			t.Fatalf("%s len %d > %d", name, len(val), maxCwd)
		}
	}
	if len(got.SourceURI) != worker.MaxAgentHistorySource || len(got.ExternalRef) > worker.MaxSessionRef ||
		utf8.RuneCountInString(got.Title) > maxTitle || !utf8.ValidString(got.Title) {
		t.Fatalf("unexpected clipped bounds: %+v", got)
	}
}

func TestSessionsFrameBounds(t *testing.T) {
	// Long listing truncates before overflowing a frame.
	now := time.Now()
	long := strings.Repeat("深", 400) + "/" + strings.Repeat("x", 2000)
	many := make([]agent.SessionInfo, 800)
	for i := range many {
		one := testSession("ref-"+strings.Repeat("r", 400), long, now)
		one.Cwd = long
		many[i] = one
	}
	rMany := &Responder{Sessions: &fakeCatalog{ids: []string{"claude-code"}, sessions: map[string][]agent.SessionInfo{"claude-code": many}}}
	listed, err := rMany.sessions(context.Background(), worker.AgentSessionsParams{})
	if err != nil || !listed.Truncated || len(listed.Sessions) == 0 {
		t.Fatalf("listed len=%d truncated=%v err=%v", len(listed.Sessions), listed.Truncated, err)
	}
	ans, err := worker.Answer("q1", listed)
	if err != nil {
		t.Fatal(err)
	}
	if f, err := worker.NewFrame("query.result", ans); err != nil || len(f.Data) == 0 {
		t.Fatalf("NewFrame = %v", err)
	}

	// 512 failing providers clip error text and fit within MaxFrameBytes.
	const providers = 512
	ids := make([]string, providers)
	failWith := make(map[string]error, providers)
	for i := 0; i < providers; i++ {
		ids[i] = fmt.Sprintf("provider-%03d", i)
		failWith[ids[i]] = errors.New(strings.Repeat("failure ", maxSessionError))
	}
	rErr := &Responder{Sessions: &fakeCatalog{ids: ids, failWith: failWith}}
	resErr, err := rErr.sessions(context.Background(), worker.AgentSessionsParams{})
	if err != nil || len(resErr.Errors) != providers {
		t.Fatalf("errors=%d err=%v", len(resErr.Errors), err)
	}
	for id, reason := range resErr.Errors {
		if len(reason) > maxSessionError {
			t.Fatalf("%s error len %d > %d", id, len(reason), maxSessionError)
		}
	}
	if f, err := worker.NewFrame("query.result", resErr); err != nil || len(f.Data) > worker.MaxFrameBytes {
		t.Fatalf("errors frame = %v (%d bytes)", err, len(f.Data))
	}
}

func TestSessionHistoryQueriesAndBounds(t *testing.T) {
	if text, cut := clipText("深", 0); text != "" || !cut {
		t.Fatalf("clipText(0) = (%q, %v)", text, cut)
	}

	// Query parameters and default limit forwarding.
	cat := &fakeCatalog{page: agent.HistoryPage{Items: []agent.HistoryItem{}}}
	r := &Responder{Sessions: cat}
	for _, tc := range []struct {
		params worker.AgentHistoryParams
		check  func(agent.HistoryQuery) bool
	}{
		{worker.AgentHistoryParams{Agent: "claude-code", Ref: "ref-1", Cursor: "c1", Limit: 7}, func(q agent.HistoryQuery) bool { return q.Limit == 7 && q.Cursor == "c1" }},
		{worker.AgentHistoryParams{Agent: "claude-code", Ref: "ref-1", Before: "c2", Limit: 7}, func(q agent.HistoryQuery) bool { return q.Before == "c2" && q.Cursor == "" }},
		{worker.AgentHistoryParams{Agent: "claude-code", Ref: "ref-1", Tail: true, Limit: 5}, func(q agent.HistoryQuery) bool { return q.Tail && q.Limit == 5 }},
		{worker.AgentHistoryParams{Agent: "claude-code", Ref: "ref-1"}, func(q agent.HistoryQuery) bool { return q.Limit == worker.MaxAgentHistoryItems }},
	} {
		if _, err := r.sessionHistory(context.Background(), tc.params); err != nil {
			t.Fatal(err)
		}
		if !tc.check(cat.asked) {
			t.Fatalf("params %+v forwarded as %+v", tc.params, cat.asked)
		}
	}

	// Single oversized message clips at rune boundary while preserving page cursors.
	longText := strings.Repeat("深", worker.MaxAgentHistoryText+100)
	rText := &Responder{Sessions: &fakeCatalog{page: agent.HistoryPage{
		Items:      []agent.HistoryItem{{AgentID: "claude-code", ExternalRef: "ref-1", MessageID: "m1", Role: "assistant", Text: longText, OccurredAt: time.Now()}},
		NextCursor: "next", SourceRev: "rev-1",
	}}}
	gotText, err := rText.sessionHistory(context.Background(), worker.AgentHistoryParams{Agent: "claude-code", Ref: "ref-1"})
	if err != nil || len(gotText.Items) != 1 {
		t.Fatalf("got=%+v err=%v", gotText, err)
	}
	item := gotText.Items[0]
	if !item.Truncated || utf8.RuneCountInString(item.Text) != worker.MaxAgentHistoryText ||
		!utf8.ValidString(item.Text) || !strings.HasPrefix(longText, item.Text) ||
		gotText.NextCursor != "next" || gotText.SourceRev != "rev-1" || gotText.Truncated {
		t.Fatalf("unexpected clipped history item/page: %+v", gotText)
	}

	// Worst-case forward page truncates, drops NextCursor, and fits within MaxFrameBytes.
	const worst = "<"
	worstItems := make([]agent.HistoryItem, worker.MaxAgentHistoryItems)
	for i := range worstItems {
		worstItems[i] = agent.HistoryItem{
			AgentID: "claude-code", MessageID: strings.Repeat(worst, maxMessageID),
			Kind: strings.Repeat(worst, maxKind), Role: strings.Repeat(worst, maxRole),
			ToolName: strings.Repeat(worst, maxToolName), Text: strings.Repeat(worst, worker.MaxAgentHistoryText),
			SourceRev: strings.Repeat(worst, maxSourceRev), OccurredAt: time.Now(),
		}
	}
	rWorst := &Responder{Sessions: &fakeCatalog{page: agent.HistoryPage{
		Items: worstItems, NextCursor: strings.Repeat(worst, worker.MaxAgentHistoryCursor), SourceRev: strings.Repeat(worst, maxSourceRev),
	}}}
	resWorst, err := rWorst.sessionHistory(context.Background(), worker.AgentHistoryParams{
		Agent: "claude-code", Ref: "ref-1", Limit: worker.MaxAgentHistoryItems,
	})
	if err != nil || len(resWorst.Items) == 0 || len(resWorst.Items) >= worker.MaxAgentHistoryItems ||
		resWorst.NextCursor != "" || !resWorst.Truncated {
		t.Fatalf("worst page len=%d next=%q truncated=%v err=%v", len(resWorst.Items), resWorst.NextCursor, resWorst.Truncated, err)
	}
	ansWorst, err := worker.Answer(strings.Repeat("q", worker.MaxQueryID), resWorst)
	if err != nil {
		t.Fatal(err)
	}
	if f, err := worker.NewFrame("query.result", ansWorst); err != nil || len(f.Data) > worker.MaxFrameBytes {
		t.Fatalf("worst history frame = %v (%d bytes)", err, len(f.Data))
	}

	// Over-item-limit forward page also drops NextCursor.
	manyShort := make([]agent.HistoryItem, worker.MaxAgentHistoryItems+5)
	for i := range manyShort {
		manyShort[i] = agent.HistoryItem{AgentID: "claude-code", ExternalRef: "ref-1", MessageID: fmt.Sprintf("m%d", i), Role: "user", Text: "short", OccurredAt: time.Now()}
	}
	rShort := &Responder{Sessions: &fakeCatalog{page: agent.HistoryPage{Items: manyShort, NextCursor: "next"}}}
	if res, err := rShort.sessionHistory(context.Background(), worker.AgentHistoryParams{Agent: "claude-code", Ref: "ref-1"}); err != nil || len(res.Items) >= len(manyShort) || res.NextCursor != "" {
		t.Fatalf("over-limit short len=%d next=%q err=%v", len(res.Items), res.NextCursor, err)
	}

	// Backward tail page keeps newest messages and updates PrevCursor.
	now := time.Now()
	tailItems := make([]agent.HistoryItem, worker.MaxAgentHistoryItems)
	for i := range tailItems {
		tailItems[i] = agent.HistoryItem{
			AgentID: "claude-code", ExternalRef: "ref-1", MessageID: fmt.Sprintf("m%d", i),
			Role: "user", Text: strings.Repeat("x", 32<<10), OccurredAt: now, Cursor: fmt.Sprintf("rev|%d", i),
		}
	}
	rTail := &Responder{Sessions: &fakeCatalog{page: agent.HistoryPage{Items: tailItems, PrevCursor: "rev|0"}}}
	resTail, err := rTail.sessionHistory(context.Background(), worker.AgentHistoryParams{
		Agent: "claude-code", Ref: "ref-1", Tail: true, Limit: worker.MaxAgentHistoryItems,
	})
	if err != nil || len(resTail.Items) == 0 || len(resTail.Items) >= len(tailItems) || !resTail.Truncated {
		t.Fatalf("tail len=%d truncated=%v err=%v", len(resTail.Items), resTail.Truncated, err)
	}
	if resTail.Items[len(resTail.Items)-1].MessageID != tailItems[len(tailItems)-1].MessageID {
		t.Fatalf("newest = %q, want %q", resTail.Items[len(resTail.Items)-1].MessageID, tailItems[len(tailItems)-1].MessageID)
	}
	wantPrev := tailItems[len(tailItems)-len(resTail.Items)].Cursor
	if resTail.PrevCursor != wantPrev {
		t.Fatalf("prev cursor = %q, want %q", resTail.PrevCursor, wantPrev)
	}
}
