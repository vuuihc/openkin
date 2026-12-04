package worker

import (
	"encoding/json"
	"testing"

	"github.com/vuuihc/openkin/internal/store"
)

var frameSamples = map[string]any{
	"hello":         validHello(),
	"hello_ack":     HelloAck{Version: ProtocolVersion, HeartbeatSeconds: 15, HubTime: 1},
	"heartbeat":     Heartbeat{LeaseID: "lease-1", WorkerID: "device-1", At: 1},
	"error":         map[string]string{"error": "boom"},
	"turn.dispatch": validDispatch(),
	"turn.event":    TurnEvent{TurnID: "turn-1", Seq: 2, Event: json.RawMessage(`{"type":"result"}`)},
	"turn.started":  TurnStarted{TurnID: "turn-1"},
	"turn.finish":   TurnFinish{TurnID: "turn-1", Status: TurnError, Error: "boom"},
	"turn.cancel":   TurnCancel{TurnID: "turn-1", Reason: "user stopped it"},
	"turn.resume":   TurnResume{TurnIDs: []string{"turn-1", "turn-2"}},
	"approval.request": ApprovalRequest{
		RequestID: "req-1", TurnID: "turn-1", Kind: "tool_use",
		Payload: json.RawMessage(`{"tool":"Bash"}`), Agent: "claude-code",
	},
	"approval.status":    ApprovalStatus{RequestID: "req-1", ApprovalID: "apr-1"},
	"approval.decision":  ApprovalDecision{RequestID: "req-1", Decision: ApprovalApproved},
	"query":              Query{ID: "q-1", Method: QueryListDirs, Params: json.RawMessage(`{"path":"/code/kin"}`)},
	"query.result":       QueryResult{ID: "q-1", Result: json.RawMessage(`{"path":"/code/kin","entries":["web"]}`)},
	"routine.notify":     RoutineNotify{Event: RoutineEventReport, EventID: "task-1", TaskID: "task-1", Title: "Routine report", Body: "body"},
	"routine.notify.ack": RoutineNotifyAck{EventID: "task-1"},
}

func TestEveryFrameKindRoundTrips(t *testing.T) {
	for kind, payload := range frameSamples {
		frame, err := NewFrame(kind, payload)
		if err != nil {
			t.Fatalf("%s: %v", kind, err)
		}
		data, err := json.Marshal(frame)
		if err != nil {
			t.Fatal(err)
		}
		var back Frame
		if err := json.Unmarshal(data, &back); err != nil {
			t.Fatal(err)
		}
		if err := back.Validate(); err != nil {
			t.Fatalf("%s: %v", kind, err)
		}
		var decoded map[string]any
		if err := json.Unmarshal(back.Data, &decoded); err != nil || len(decoded) == 0 {
			t.Fatalf("%s decoded=%v err=%v", kind, decoded, err)
		}
	}
	for kind := range allowedFrameKinds {
		if _, ok := frameSamples[kind]; !ok {
			t.Errorf("frame kind %q missing from frameSamples", kind)
		}
	}
	for _, legacy := range []string{"unknown", "assignment", "event", "cancel", "task_event", "lease", "ack"} {
		if _, err := NewFrame(legacy, map[string]string{}); err == nil {
			t.Errorf("frame kind %q still accepted", legacy)
		}
	}
}

func TestProtocolContractsAndValidations(t *testing.T) {
	for _, tc := range []struct{ wire, stored string }{
		{ApprovalApproved, store.DecisionApproved},
		{ApprovalDenied, store.DecisionDenied},
		{ApprovalExpired, store.DecisionExpired},
	} {
		if tc.wire != tc.stored {
			t.Errorf("wire %q != store %q", tc.wire, tc.stored)
		}
	}

	// RoutineNotify does not serialize authority-bearing fields.
	raw, err := json.Marshal(RoutineNotify{
		Event: RoutineEventReport, EventID: "task-1", TaskID: "task-1",
		RoutineID: "rt-1", Title: "Routine report", Body: "body",
	})
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	_ = json.Unmarshal(raw, &fields)
	allowed := map[string]bool{"event": true, "event_id": true, "task_id": true, "routine_id": true, "title": true, "body": true}
	for k := range fields {
		if !allowed[k] {
			t.Fatalf("RoutineNotify carries unexpected field %q", k)
		}
	}

	// WorkspaceRoot.RootPath normalization.
	for _, tc := range []struct {
		root WorkspaceRoot
		want string
	}{
		{WorkspaceRoot{Path: "/code/openkin"}, "/code/openkin"},
		{WorkspaceRoot{Path: "/code/openkin/"}, "/code/openkin"},
		{WorkspaceRoot{Path: "/code/openkin", RelativePath: "internal/task"}, "/code/openkin/internal/task"},
		{WorkspaceRoot{Path: "/code/openkin", RelativePath: "."}, "/code/openkin"},
		{WorkspaceRoot{Path: `C:\code\openkin`}, `C:\code\openkin`},
		{WorkspaceRoot{Path: `C:\code\openkin`, RelativePath: "internal/task"}, `C:\code\openkin\internal\task`},
		{WorkspaceRoot{Path: `\\nas\code\openkin`, RelativePath: "internal"}, `\\nas\code\openkin\internal`},
	} {
		if got := tc.root.RootPath(); got != tc.want || tc.root.Validate() != nil {
			t.Fatalf("RootPath(%+v) = %q (%v), want %q", tc.root, got, tc.root.Validate(), tc.want)
		}
	}

	dupHello := validHello()
	dupHello.Agents = append(dupHello.Agents, dupHello.Agents[0])
	blankAgent := validHello()
	blankAgent.Agents[0].ID = "  "

	checkValidations(t, []valCase{
		{"hello duplicate agent", dupHello, "", true},
		{"hello blank agent id", blankAgent, "", true},
		{"hello escaping root", Hello{Version: ProtocolVersion, WorkerID: "d", Agents: []Agent{{ID: "a"}}, WorkspaceRoots: []WorkspaceRoot{{Path: "/code", RelativePath: "../.."}}, MaxConcurrent: 1}, "", true},
		{"hello_ack zero heartbeat", HelloAck{Version: ProtocolVersion, HeartbeatSeconds: 0}, "", true},

		{"notify report", RoutineNotify{Event: RoutineEventReport, EventID: "task-1", TaskID: "task-1", Title: "Routine report", Body: "body"}, "", false},
		{"notify disabled", RoutineNotify{Event: RoutineEventDisabled, EventID: "rt-1", RoutineID: "rt-1", Title: "Routine disabled"}, "", false},
		{"notify unknown event", RoutineNotify{Event: "banner", EventID: "e", TaskID: "t"}, "", true},
		{"notify report no task", RoutineNotify{Event: RoutineEventReport, EventID: "e"}, "", true},
		{"notify disabled no routine", RoutineNotify{Event: RoutineEventDisabled, EventID: "e"}, "", true},
		{"notify no event id", RoutineNotify{Event: RoutineEventReport, TaskID: "t"}, "", true},
		{"notify event id too long", RoutineNotify{Event: RoutineEventReport, EventID: longStr(MaxRoutineNotifyEventID + 1), TaskID: "t"}, "", true},
		{"notify title too long", RoutineNotify{Event: RoutineEventReport, EventID: "e", TaskID: "t", Title: longStr(MaxRoutineNotifyTitle + 1)}, "", true},
		{"notify body too long", RoutineNotify{Event: RoutineEventReport, EventID: "e", TaskID: "t", Body: longStr(MaxRoutineNotifyBody + 1)}, "", true},
		{"notify task id slash", RoutineNotify{Event: RoutineEventReport, EventID: "e", TaskID: "a/b"}, "", true},

		{"root valid", WorkspaceRoot{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: "internal"}, "", false},
		{"root windows", WorkspaceRoot{Path: `C:\code`}, "", false},
		{"root windows rel", WorkspaceRoot{Path: `C:\code\openkin`, RemoteURL: "github.com/vuuihc/openkin", RelativePath: `internal\task`}, "", false},
		{"root blank", WorkspaceRoot{Path: "  "}, "", true},
		{"root relative", WorkspaceRoot{Path: "code/openkin"}, "", true},
		{"root escaping", WorkspaceRoot{Path: "/code/openkin", RelativePath: "../../etc"}, "", true},
		{"root abs rel", WorkspaceRoot{Path: "/code/openkin", RelativePath: "/etc"}, "", true},
		{"root nested escape", WorkspaceRoot{Path: "/code/openkin", RelativePath: "sub/../../etc"}, "", true},
		{"root leading dotdot", WorkspaceRoot{Path: "/code/openkin", RelativePath: ".."}, "", true},
		{"root backslash escape", WorkspaceRoot{Path: "/code/openkin", RelativePath: `..\etc`}, "", true},
		{"root backslash nested", WorkspaceRoot{Path: "/code/openkin", RelativePath: `sub\..\..\etc`}, "", true},
		{"root dotdot slash", WorkspaceRoot{Path: "/code/openkin", RelativePath: "sub/.."}, "", true},
		{"root trailing backslash up", WorkspaceRoot{Path: "/code/openkin", RelativePath: `sub/..\..`}, "", true},
		{"root remote user", WorkspaceRoot{Path: "/code/openkin", RemoteURL: "ssh://git@github.com/vuuihc/openkin"}, "", true},
		{"root remote token", WorkspaceRoot{Path: "/code/openkin", RemoteURL: "x-access-token:ghp_secret@github.com/vuuihc/openkin"}, "", true},
		{"root remote scheme", WorkspaceRoot{Path: "/code/openkin", RemoteURL: "https://github.com/vuuihc/openkin"}, "", true},
		{"root remote scp", WorkspaceRoot{Path: "/code/openkin", RemoteURL: "git@github.com:vuuihc/openkin.git"}, "", true},
		{"root remote query", WorkspaceRoot{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin?token=x"}, "", true},
		{"root remote fragment", WorkspaceRoot{Path: "/code/openkin", RemoteURL: "github.com/vuuihc/openkin#main"}, "", true},
	})
}
