package acp

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/approvalbridge"
)

type approvalBridge struct {
	client    *approvalbridge.Client
	taskID    string
	execution approvalbridge.Execution
}

func newApprovalBridge(client *approvalbridge.Client, spec adapter.TaskSpec) *approvalBridge {
	return &approvalBridge{
		client: client,
		taskID: spec.ID,
		execution: approvalbridge.Execution{
			ID:    spec.Execution.ID,
			Agent: spec.Execution.Agent,
			Step:  spec.Execution.Step,
			Model: spec.Execution.Model,
		},
	}
}

func (b *approvalBridge) requestPermission(ctx context.Context, request permissionRequest) (permissionResponse, bool) {
	options := request.Options
	if len(options) == 0 {
		return cancelledOutcome(), false
	}
	if !hasAllowOption(options) {
		if response, ok := selectedOutcome(options, permissionKindReject1); ok {
			return response, false
		}
		return cancelledOutcome(), false
	}
	if b == nil || b.client == nil || b.client.DaemonURL == "" || b.client.Token == "" {
		return cancelledOutcome(), false
	}

	id, err := b.client.CreateApproval(ctx, b.taskID, "tool_use", b.payload(request), b.execution)
	if err != nil {
		return cancelledOutcome(), false
	}
	decision, err := b.client.WaitApproval(ctx, id)
	if err != nil {
		return cancelledOutcome(), true
	}
	switch decision {
	case "approved":
		if response, ok := selectedOutcome(options, permissionKindAllowOne); ok {
			return response, true
		}
		if response, ok := selectedOutcome(options, permissionKindAllowAll); ok {
			return response, true
		}
		// The decision was yes and the agent offered no way to say yes.
		return cancelledOutcome(), true
	case "denied":
		if response, ok := selectedOutcome(options, permissionKindReject1); ok {
			return response, true
		}
		if response, ok := selectedOutcome(options, permissionKindRejectAl); ok {
			return response, true
		}
		return cancelledOutcome(), true
	default:
		// `expired` and anything else: the question outlived its answer.
		return cancelledOutcome(), true
	}
}

func (b *approvalBridge) payload(request permissionRequest) json.RawMessage {
	var call toolCall
	_ = json.Unmarshal(request.ToolCall, &call)

	payload := map[string]any{
		"tool_name":   toolName(call),
		"tool_use_id": call.ToolCallID,
		"options":     request.Options,
	}
	if len(call.RawInput) > 0 && string(call.RawInput) != "null" {
		payload["input"] = call.RawInput
	} else if len(request.ToolCall) > 0 {
		payload["input"] = request.ToolCall
	}
	if kind := strings.TrimSpace(call.Kind); kind != "" {
		payload["tool_kind"] = kind
	}
	return mustMarshal(payload)
}
