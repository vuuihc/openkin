package acp

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/approvalbridge"
)

func allowOptionIDs(options []permissionItem) map[string]bool {
	out := map[string]bool{}
	for _, kind := range []string{permissionKindAllowOne, permissionKindAllowAll} {
		if id := optionOfKind(options, kind); id != "" {
			out[id] = true
		}
	}
	return out
}

func assertAllowEarned(t *testing.T, decision string, options []permissionItem, resp permissionResponse) {
	t.Helper()
	if resp.Outcome.Outcome == "selected" && allowOptionIDs(options)[resp.Outcome.OptionID] && decision != "approved" {
		t.Fatalf("allow option selected on %q decision: %+v", decision, resp.Outcome)
	}
}

func TestBridgeDecisionsAndPayloads(t *testing.T) {
	for _, tc := range []struct {
		name     string
		decision string
		options  []permissionItem
		want     string
	}{
		{"approve", "approved", []permissionItem{optAllowOnce, optAllowAlways, optRejectOnce}, "allow-once"},
		{"approve always only", "approved", []permissionItem{optAllowAlways, optRejectOnce}, "allow-always"},
		{"deny", "denied", []permissionItem{optAllowOnce, optRejectOnce}, "reject-once"},
		{"approve no allow option", "approved", []permissionItem{optRejectOnce}, "reject-once"},
		{"expired", "expired", []permissionItem{optAllowOnce}, ""},
		{"unknown decision", "maybe", []permissionItem{optAllowOnce}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			inbox := newFakeInbox(t, tc.decision)
			resp, recorded := bridgeFor(inbox).requestPermission(context.Background(), question(tc.options...))
			if recorded != (inbox.created == 1) {
				t.Fatalf("recorded=%v with created=%d", recorded, inbox.created)
			}
			assertAllowEarned(t, tc.decision, tc.options, resp)
			if tc.want != "" && (resp.Outcome.Outcome != "selected" || resp.Outcome.OptionID != tc.want) {
				t.Fatalf("outcome=%+v, want selected %q", resp.Outcome, tc.want)
			}
		})
	}

	t.Run("payload metadata", func(t *testing.T) {
		inbox := newFakeInbox(t, "approved")
		_, recorded := bridgeFor(inbox).requestPermission(context.Background(), question(optAllowOnce, optRejectOnce))
		if inbox.created != 1 || !recorded {
			t.Fatalf("created=%d recorded=%v", inbox.created, recorded)
		}
		b := inbox.body
		if b["task_id"] != "task-1" || b["kind"] != "tool_use" ||
			b["execution_id"] != "exec-1" || b["execution_agent"] != "acp" ||
			b["execution_step"] != float64(2) || b["execution_model"] != "fast" {
			t.Fatalf("body=%v", b)
		}
		p, _ := b["payload"].(map[string]any)
		inp, _ := p["input"].(map[string]any)
		opts, _ := p["options"].([]any)
		if p["tool_name"] != "Write file" || p["tool_use_id"] != "call-1" || p["tool_kind"] != "edit" ||
			inp["path"] != "/tmp/x" || len(opts) != 2 {
			t.Fatalf("payload=%v", p)
		}
	})
}

func TestBridgeSkipsInboxOrCancelsUnanswered(t *testing.T) {
	for _, tc := range []struct {
		name    string
		options []permissionItem
	}{
		{"only rejects", []permissionItem{optRejectOnce}},
		{"empty options", nil},
		{"unnamed allow", []permissionItem{{OptionID: "", Name: "Allow", Kind: permissionKindAllowOne}}},
		{"unknown kind", []permissionItem{{OptionID: "go", Name: "Go", Kind: "allow_this_time"}}},
	} {
		t.Run("no ask/"+tc.name, func(t *testing.T) {
			inbox := newFakeInbox(t, "approved")
			resp, recorded := bridgeFor(inbox).requestPermission(context.Background(), question(tc.options...))
			if inbox.created != 0 || recorded {
				t.Fatalf("created=%d recorded=%v, want 0/false", inbox.created, recorded)
			}
			assertAllowEarned(t, "approved", tc.options, resp)
		})
	}

	t.Run("cancelled while waiting", func(t *testing.T) {
		inbox := newFakeInbox(t, "")
		ctx, cancel := context.WithCancel(context.Background())
		go func() { time.Sleep(20 * time.Millisecond); cancel() }()
		resp, recorded := bridgeFor(inbox).requestPermission(ctx, question(optAllowOnce, optRejectOnce))
		if resp.Outcome.Outcome != "cancelled" || inbox.body == nil || !recorded {
			t.Fatalf("outcome=%+v body=%v recorded=%v", resp.Outcome, inbox.body, recorded)
		}
	})

	t.Run("daemon error", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "nope", http.StatusInternalServerError)
		}))
		t.Cleanup(srv.Close)
		b := newApprovalBridge(&approvalbridge.Client{DaemonURL: srv.URL, Token: "t", HTTPClient: srv.Client()}, adapter.TaskSpec{ID: "t1"})
		resp, recorded := b.requestPermission(context.Background(), question(optAllowOnce))
		if resp.Outcome.Outcome != "cancelled" || recorded {
			t.Fatalf("outcome=%+v recorded=%v", resp.Outcome, recorded)
		}
	})

	for name, b := range map[string]*approvalBridge{
		"nil":       nil,
		"no client": {client: &approvalbridge.Client{}},
		"no token":  newApprovalBridge(&approvalbridge.Client{DaemonURL: "http://127.0.0.1:1"}, adapter.TaskSpec{ID: "t1"}),
		"empty":     {},
	} {
		t.Run("unconfigured/"+name, func(t *testing.T) {
			resp, recorded := b.requestPermission(context.Background(), question(optAllowOnce, optRejectOnce))
			if resp.Outcome.Outcome != "cancelled" || recorded {
				t.Fatalf("outcome=%+v recorded=%v", resp.Outcome, recorded)
			}
		})
	}
}
