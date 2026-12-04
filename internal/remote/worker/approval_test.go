package worker

import (
	"encoding/json"
	"testing"
)

func TestApprovalValidation(t *testing.T) {
	checkValidations(t, []valCase{
		{"request valid", ApprovalRequest{RequestID: "req-1", TurnID: "turn-1", Kind: "tool_use"}, "", false},
		{"request payload at limit", ApprovalRequest{RequestID: "req-1", TurnID: "turn-1", Payload: json.RawMessage(`"` + longStr(MaxApprovalPayload-2) + `"`)}, "", false},
		{"request payload past limit", ApprovalRequest{RequestID: "req-1", TurnID: "turn-1", Payload: json.RawMessage(`"` + longStr(MaxApprovalPayload) + `"`)}, "", true},
		{"request no id", ApprovalRequest{TurnID: "turn-1"}, "", true},
		{"request id past limit", ApprovalRequest{RequestID: longStr(MaxApprovalID + 1), TurnID: "turn-1"}, "", true},
		{"request no turn", ApprovalRequest{RequestID: "req-1"}, "", true},
		{"request kind past limit", ApprovalRequest{RequestID: "req-1", TurnID: "turn-1", Kind: longStr(MaxApprovalKind + 1)}, "", true},
		{"request agent past limit", ApprovalRequest{RequestID: "req-1", TurnID: "turn-1", Agent: longStr(MaxApprovalAgent + 1)}, "", true},
		{"request model past limit", ApprovalRequest{RequestID: "req-1", TurnID: "turn-1", Model: longStr(MaxApprovalModel + 1)}, "", true},
		{"request negative step", ApprovalRequest{RequestID: "req-1", TurnID: "turn-1", Step: -1}, "", true},

		{"status accepted", ApprovalStatus{RequestID: "req-1", ApprovalID: "apr-1"}, "", false},
		{"status refused", ApprovalStatus{RequestID: "req-1", Error: "not this turn"}, "", false},
		{"status neither", ApprovalStatus{RequestID: "req-1"}, "", true},
		{"status both", ApprovalStatus{RequestID: "req-1", ApprovalID: "apr-1", Error: "no"}, "", true},
		{"status reason past limit", ApprovalStatus{RequestID: "req-1", Error: longStr(MaxApprovalError + 1)}, "", true},

		{"decision approved", ApprovalDecision{RequestID: "req-1", Decision: ApprovalApproved}, "", false},
		{"decision denied", ApprovalDecision{RequestID: "req-1", Decision: ApprovalDenied}, "", false},
		{"decision expired", ApprovalDecision{RequestID: "req-1", Decision: ApprovalExpired}, "", false},
		{"decision empty", ApprovalDecision{RequestID: "req-1"}, "", true},
		{"decision pending", ApprovalDecision{RequestID: "req-1", Decision: "pending"}, "", true},
		{"decision unknown", ApprovalDecision{RequestID: "req-1", Decision: "maybe"}, "", true},
	})
}
