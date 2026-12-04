package worker

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestQueryValidationAndParams(t *testing.T) {
	checkValidations(t, []valCase{
		{"query unknown method allowed", Query{ID: "q-1", Method: "fs.wat"}, "", false},
		{"query no id", Query{Method: QueryListDirs}, "id", true},
		{"query blank id", Query{ID: "  ", Method: QueryListDirs}, "id", true},
		{"query no method", Query{ID: "q-1"}, "method", true},
		{"query id bound", Query{ID: strings.Repeat("i", MaxQueryID+1), Method: QueryListDirs}, "id", true},
		{"query method bound", Query{ID: "q-1", Method: strings.Repeat("m", MaxMethod+1)}, "method", true},
		{"query params bound", Query{ID: "q-1", Method: QueryListDirs, Params: make([]byte, MaxQueryParams+1)}, "params", true},

		{"list_dirs empty", ListDirsParams{}, "", false},
		{"list_dirs abs", ListDirsParams{Path: "/code/kin"}, "", false},
		{"list_dirs rel", ListDirsParams{Path: "code/kin"}, "", true},
		{"list_dirs oversize", ListDirsParams{Path: strings.Repeat("p", MaxCwd+1)}, "", true},

		{"task_events valid", TaskEventsParams{ID: "t-1", SinceSeq: 7, Limit: 50}, "", false},
		{"task_events negative", TaskEventsParams{ID: "t-1", Limit: -1}, "", true},
		{"task_events oversize", TaskEventsParams{ID: "t-1", Limit: MaxTaskEvents + 1}, "", true},

		{"repo shorthand", RepoBranchesParams{Repo: "owner/repo"}, "", false},
		{"repo url", RepoBranchesParams{Repo: "https://github.com/owner/repo.git"}, "", false},
		{"repo local", RepoBranchesParams{Repo: "/srv/git/repo.git"}, "", false},
		{"repo empty", RepoBranchesParams{}, "repo", true},
		{"repo blank", RepoBranchesParams{Repo: "  "}, "repo", true},
		{"repo oversize", RepoBranchesParams{Repo: strings.Repeat("r", MaxRepo+1)}, "repo", true},
		{"repo option", RepoBranchesParams{Repo: "--upload-pack=/bin/sh"}, "dash", true},
		{"repo newline", RepoBranchesParams{Repo: "owner/repo\n--upload-pack=/bin/sh"}, "control", true},
		{"prepare no branch", RepoPrepareParams{Repo: "owner/repo"}, "", false},
		{"prepare branch", RepoPrepareParams{Repo: "owner/repo", Branch: "main"}, "", false},
		{"prepare no repo", RepoPrepareParams{Branch: "main"}, "repo", true},
		{"prepare option branch", RepoPrepareParams{Repo: "owner/repo", Branch: "-f"}, "dash", true},
		{"prepare newline branch", RepoPrepareParams{Repo: "owner/repo", Branch: "main\n-f"}, "control", true},
		{"prepare oversize branch", RepoPrepareParams{Repo: "owner/repo", Branch: strings.Repeat("b", MaxBranch+1)}, "branch", true},

		{"sessions all", AgentSessionsParams{}, "", false},
		{"sessions named", AgentSessionsParams{Agent: "claude-code", Limit: MaxAgentQuery}, "", false},
		{"sessions agent oversize", AgentSessionsParams{Agent: strings.Repeat("a", MaxAgentID+1)}, "agent", true},
		{"sessions limit oversize", AgentSessionsParams{Limit: MaxAgentQuery + 1}, "limit", true},
		{"sessions negative limit", AgentSessionsParams{Limit: -1}, "limit", true},

		{"history with cursor", AgentHistoryParams{Agent: "claude-code", Ref: "ref-1", Cursor: "c1", Limit: MaxAgentHistoryItems}, "", false},
		{"history tail with source", AgentHistoryParams{Agent: "claude-code", Ref: "ref-1", SourceURI: "file:///p/ref-1.jsonl", Tail: true}, "", false},
		{"history tail with cursor", AgentHistoryParams{Agent: "claude-code", Ref: "ref-1", Cursor: "c1", Tail: true}, "tail", true},
		{"history opaque ref", AgentHistoryParams{Agent: "claude-code", Ref: "../a/b\n-c"}, "", false},
		{"history no agent", AgentHistoryParams{Ref: "ref-1"}, "agent", true},
		{"history no ref", AgentHistoryParams{Agent: "claude-code"}, "ref", true},
		{"history ref oversize", AgentHistoryParams{Agent: "claude-code", Ref: strings.Repeat("r", MaxSessionRef+1)}, "ref", true},
		{"history cursor oversize", AgentHistoryParams{Agent: "claude-code", Ref: "ref-1", Cursor: strings.Repeat("c", MaxAgentHistoryCursor+1)}, "cursor", true},
		{"history source oversize", AgentHistoryParams{Agent: "claude-code", Ref: "ref-1", SourceURI: strings.Repeat("s", MaxAgentHistorySource+1)}, "source_uri", true},
		{"history limit oversize", AgentHistoryParams{Agent: "claude-code", Ref: "ref-1", Limit: MaxAgentHistoryItems + 1}, "limit", true},
		{"history negative limit", AgentHistoryParams{Agent: "claude-code", Ref: "ref-1", Limit: -1}, "limit", true},

		{"routines list", RoutinesParams{Method: "GET", Path: "/api/routines?page=1&q=..%2Fnotes"}, "", false},
		{"routines long search", RoutinesParams{Method: "GET", Path: "/api/routines?q=" + strings.Repeat("q", MaxRoutinePath)}, "", false},
		{"routines post", RoutinesParams{Method: "POST", Path: "/api/routines", Body: []byte(`{"title":"t"}`)}, "", false},
		{"routines patch", RoutinesParams{Method: "PATCH", Path: "/api/routines/x", Body: []byte(`{}`)}, "", false},
		{"routines delete", RoutinesParams{Method: "DELETE", Path: "/api/routines/x"}, "", false},
		{"routines run-now", RoutinesParams{Method: "POST", Path: "/api/routines/x/run-now"}, "", false},
		{"routines run read", RoutinesParams{Method: "POST", Path: "/api/routines/runs/t-1/read"}, "", false},
		{"routines bad method", RoutinesParams{Method: "PUT", Path: "/api/routines"}, "method", true},
		{"routines wrong subtree", RoutinesParams{Method: "GET", Path: "/api/tasks"}, "/api/routines", true},
		{"routines prefix trap", RoutinesParams{Method: "GET", Path: "/api/routinesx"}, "/api/routines", true},
		{"routines traversal", RoutinesParams{Method: "GET", Path: "/api/routines/../../api/tasks"}, "plain console path", true},
		{"routines encoded sep", RoutinesParams{Method: "GET", Path: "/api/routines/x%3Fdevice%3Dother"}, "plain console path", true},
		{"routines abs url", RoutinesParams{Method: "GET", Path: "http://elsewhere/api/routines"}, "/api/routines", true},
		{"routines route oversize", RoutinesParams{Method: "GET", Path: "/api/routines/" + strings.Repeat("x", MaxRoutinePath)}, "route", true},
		{"routines body oversize", RoutinesParams{Method: "POST", Path: "/api/routines", Body: make([]byte, MaxRoutineBody+1)}, "body", true},
	})
}

func TestQueryResultsWireBoundsAndNames(t *testing.T) {
	// Answer vs Refuse vs Empty QueryResult.
	ans, err := Answer("q-1", ListDirsResult{Path: "/code", Entries: []string{"kin"}})
	if err != nil || ans.Validate() != nil {
		t.Fatalf("Answer = (%+v, %v)", ans, err)
	}
	var listed ListDirsResult
	if err := ans.Into(&listed); err != nil || listed.Path != "/code" || len(listed.Entries) != 1 {
		t.Fatalf("Into = (%+v, %v)", listed, err)
	}
	ref, err := Refuse("q-2", errors.New("/etc is not a directory this machine works in"))
	if err != nil || ref.Validate() != nil {
		t.Fatalf("Refuse = (%+v, %v)", ref, err)
	}
	if err := ref.Into(&listed); err == nil || !strings.Contains(err.Error(), "not a directory this machine works in") {
		t.Fatalf("ref.Into = %v", err)
	}
	empty := QueryResult{ID: "q-3"}
	if err := empty.Validate(); err != nil {
		t.Fatal(err)
	}
	if err := empty.Into(&listed); err == nil || !strings.Contains(err.Error(), "q-3") {
		t.Fatalf("empty.Into = %v", err)
	}
	if _, err := Answer("  ", ListDirsResult{}); err == nil {
		t.Fatal("Answer accepted blank ID")
	}

	// PR title bounded in runes, not bytes.
	atBound := strings.Repeat("标", MaxPRTitle)
	if err := ValidatePRWords(atBound, ""); err != nil {
		t.Fatalf("rune-bound title failed: %v", err)
	}
	if err := ValidatePRWords(atBound+"题", ""); err == nil {
		t.Fatal("over-rune title accepted")
	}
	if err := ValidatePRWords("t", strings.Repeat("x", MaxPRBody+1)); err == nil {
		t.Fatal("over-body accepted")
	}

	// Session wire JSON field names.
	sessRes, _ := Answer("q1", AgentSessionsResult{
		Sessions:  []AgentSession{{AgentID: "claude-code", ExternalRef: "ref-1", Title: "t", CreatedAt: 1}},
		Errors:    map[string]string{"codex": "no catalog"},
		Truncated: true,
	})
	wantSess := `{"sessions":[{"agent_id":"claude-code","external_ref":"ref-1","title":"t","created_at":1}],"errors":{"codex":"no catalog"},"truncated":true}`
	if string(sessRes.Result) != wantSess {
		t.Fatalf("sessions json = %s\nwant %s", sessRes.Result, wantSess)
	}
	histRes, _ := Answer("q2", AgentHistoryResult{
		Items:      []AgentHistoryItem{{MessageID: "m1", Role: "user", Text: "hi", OccurredAt: 2, Truncated: true}},
		NextCursor: "c1", SourceRev: "rev-1",
	})
	wantHist := `{"items":[{"message_id":"m1","role":"user","text":"hi","occurred_at":2,"truncated":true}],"next_cursor":"c1","source_rev":"rev-1"}`
	if string(histRes.Result) != wantHist {
		t.Fatalf("history json = %s\nwant %s", histRes.Result, wantHist)
	}

	// Routine request & response bounds fit within MaxFrameBytes.
	promptBody, _ := json.Marshal(map[string]string{"prompt": strings.Repeat("x", 128<<10)})
	for _, req := range []RoutinesParams{
		{Method: "PATCH", Path: "/api/routines/example", Body: promptBody},
		{Method: "PATCH", Path: "/api/routines/" + strings.Repeat("q", MaxRoutinePath-len("/api/routines/")), Body: make([]byte, MaxRoutineBody)},
	} {
		if err := req.Validate(); err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(req)
		if len(raw) > MaxQueryParams {
			t.Fatalf("params %d > %d", len(raw), MaxQueryParams)
		}
		f, err := NewFrame("query", Query{ID: "q-1", Method: QueryRoutines, Params: raw})
		if err != nil {
			t.Fatal(err)
		}
		if enc, err := json.Marshal(f); err != nil || len(enc) > MaxFrameBytes {
			t.Fatalf("frame %d bytes (%v)", len(enc), err)
		}
	}
	maxResp, err := Answer("q-1", RoutinesResult{Status: 200, Body: make([]byte, MaxRoutineResponse)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := NewFrame("query.result", maxResp); err != nil {
		t.Fatalf("max routine response failed frame: %v", err)
	}
}
