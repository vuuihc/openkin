package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"nhooyr.io/websocket"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/approvalbridge"
	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

func nodeFramesWithApprovals(turns *node.Turns, approvals *node.Approvals) func(context.Context, node.Sender, worker.Frame) error {
	return func(ctx context.Context, sender node.Sender, frame worker.Frame) error {
		if frame.Kind == "approval.request" {
			return approvals.Route(ctx, sender, frame)
		}
		return turns.RouteFrame(ctx, sender, frame)
	}
}

func startApprovalNode(t *testing.T, hubURL, deviceToken string, roots []string, agent adapter.Adapter, relay *node.ApprovalRelay) context.CancelFunc {
	t.Helper()
	executor := &node.Executor{Runners: e2eRunners{agent: agent}, Roots: roots}
	relay.Executor = executor
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go func() {
		_ = node.Run(ctx, node.ClientConfig{
			HubURL: hubURL, Token: deviceToken, Hello: helloFunc(nodeHello(roots...)),
			OnFrame: func(ctx context.Context, frame worker.Frame) error {
				if frame.Kind == "approval.status" || frame.Kind == "approval.decision" {
					return relay.Handle(ctx, frame)
				}
				return executor.Handle(ctx, frame)
			},
			OnReady: func(send node.WriteFunc) {
				executor.SetSender(send)
				relay.SetSender(send)
			},
		})
	}()
	return cancel
}

type askingAgent struct {
	client *approvalbridge.Client
	asked  chan string
	heard  chan string
}

func (a *askingAgent) Start(ctx context.Context, spec adapter.TaskSpec) (adapter.RunHandle, error) {
	ch := make(chan adapter.Event, 2)
	go func() {
		defer close(ch)
		fail := func(msg string) {
			p, _ := json.Marshal(map[string]string{"message": msg})
			ch <- adapter.Event{Type: "error", Payload: p}
		}
		id, err := a.client.CreateApproval(ctx, spec.ID, "tool_use",
			json.RawMessage(`{"tool_name":"Bash","input":{"command":"ls"}}`),
			approvalbridge.Execution{ID: spec.Execution.ID, Agent: spec.Execution.Agent})
		if err != nil {
			fail("create approval: " + err.Error())
			return
		}
		a.asked <- id
		decision, err := a.client.WaitApproval(ctx, id)
		if err != nil {
			fail("wait approval: " + err.Error())
			return
		}
		a.heard <- decision
		if decision != store.DecisionApproved {
			fail("permission was " + decision)
			return
		}
		ch <- adapter.Event{Type: "result", Payload: json.RawMessage(`{"is_error":false}`)}
	}()
	return &testHandle{ch: ch}, nil
}

type recordingSender struct {
	deviceID string
	mu       sync.Mutex
	frames   []worker.Frame
}

func (s *recordingSender) DeviceID() string                   { return s.deviceID }
func (s *recordingSender) Generation() uint64                 { return 1 }
func (s *recordingSender) Close(websocket.StatusCode, string) {}
func (s *recordingSender) Send(_ context.Context, f worker.Frame) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.frames = append(s.frames, f)
	return nil
}

func TestNodeApprovalRelayLifecycle(t *testing.T) {
	setup := func(t *testing.T) (*Server, string, *node.Connections, *node.Turns, *node.Approvals, *askingAgent, context.CancelFunc, string, string) {
		t.Helper()
		var approvals *node.Approvals
		s, master, conns, turns := remoteHub(t, func(_ *node.Turns, sender node.Sender) {
			if approvals != nil {
				approvals.Abandon(sender)
			}
		})
		approvals = &node.Approvals{Turns: turns, Engine: s.Engine, Poll: 20 * time.Millisecond}
		s.NodeFrames = nodeFramesWithApprovals(turns, approvals)
		hub := httptest.NewServer(s.Handler())
		t.Cleanup(hub.Close)

		deviceToken, deviceID := pairDevice(t, s.Handler(), master)
		relay := &node.ApprovalRelay{}
		localS, localTok := newTestServerWith(t, nil, func(srv *Server) { srv.ApprovalRelay = relay })
		local := httptest.NewServer(localS.Handler())
		t.Cleanup(local.Close)

		ag := &askingAgent{client: &approvalbridge.Client{DaemonURL: local.URL, Token: localTok}, asked: make(chan string, 1), heard: make(chan string, 1)}
		work := t.TempDir()
		stop := startApprovalNode(t, hub.URL, deviceToken, []string{work}, ag, relay)
		awaitOnline(t, conns, deviceID)
		return s, master, conns, turns, approvals, ag, stop, deviceID, work
	}

	awaitPending := func(t *testing.T, s *Server, taskID string) store.Approval {
		t.Helper()
		var found store.Approval
		awaitUntil(t, 10*time.Second, "pending approval", func() bool {
			list, err := s.Engine.ListApprovals(t.Context(), store.ListApprovalsOpts{Status: store.DecisionPending, Scope: store.Unscoped()})
			if err == nil {
				for _, a := range list {
					if a.TaskID == taskID {
						found = a
						return true
					}
				}
			}
			return false
		})
		return found
	}

	t.Run("approved end to end", func(t *testing.T) {
		s, master, _, turns, approvals, ag, _, deviceID, work := setup(t)
		created := createTask(t, s.Handler(), master, map[string]any{"agent": "claude-code", "cwd": work, "prompt": "ask", "executing_device_id": deviceID})
		id := <-ag.asked
		appr := awaitPending(t, s, created.ID)
		if appr.ID != id || appr.Kind != "tool_use" || appr.ExecutionID == nil || *appr.ExecutionID == "" || appr.ExecutionAgent == nil || *appr.ExecutionAgent != "claude-code" {
			t.Fatalf("approval = %+v (asked=%s)", appr, id)
		}
		mustStatus(t, postJSON(t, s.Handler(), "/api/approvals/"+appr.ID+"/decision", master, map[string]string{"decision": store.DecisionApproved}), http.StatusOK)
		if decision := <-ag.heard; decision != store.DecisionApproved {
			t.Fatalf("agent heard %q", decision)
		}
		awaitTaskStatus(t, s, created.ID, task.StatusSucceeded)
		if len(approvals.Pending()) != 0 || len(turns.Running("")) != 0 {
			t.Fatalf("leftover pending=%v turns=%v", approvals.Pending(), turns.Running(""))
		}
	})

	t.Run("expires on node disconnect", func(t *testing.T) {
		s, master, _, _, _, ag, stop, deviceID, work := setup(t)
		created := createTask(t, s.Handler(), master, map[string]any{"agent": "claude-code", "cwd": work, "prompt": "ask", "executing_device_id": deviceID})
		<-ag.asked
		appr := awaitPending(t, s, created.ID)
		stop()

		awaitUntil(t, 10*time.Second, "approval expired", func() bool {
			stored, err := s.Store.GetApproval(t.Context(), appr.ID)
			return err == nil && stored.Decision != store.DecisionPending
		})
		stored, _ := s.Store.GetApproval(t.Context(), appr.ID)
		if stored.Decision != store.DecisionExpired || stored.DecidedVia == nil || *stored.DecidedVia != "device_disconnected" {
			t.Fatalf("expired approval = %+v", stored)
		}
		awaitTaskStatus(t, s, created.ID, task.StatusFailed)
	})

	t.Run("unknown turn replies with status error and turn cancel", func(t *testing.T) {
		s, _, _ := nodeTestServer(t)
		s.NodeFrames = func(context.Context, node.Sender, worker.Frame) error { return node.ErrTurnUnknown }
		sender := &recordingSender{deviceID: "device-1"}
		frame, _ := worker.NewFrame("approval.request", worker.ApprovalRequest{RequestID: "req-1", TurnID: "turn-gone", Kind: "tool_use", Agent: "claude-code"})
		if err := s.routeNodeFrame(t.Context(), sender, frame, newUnknownTurnCancels()); !errors.Is(err, node.ErrTurnUnknown) {
			t.Fatalf("err = %v", err)
		}
		var gotStatus, gotCancel bool
		for _, f := range sender.frames {
			switch f.Kind {
			case "approval.status":
				st, err := node.Decode[worker.ApprovalStatus](f)
				if err == nil && st.RequestID == "req-1" && st.Error != "" && st.ApprovalID == "" {
					gotStatus = true
				}
			case "turn.cancel":
				c, err := node.Decode[worker.TurnCancel](f)
				if err == nil && c.TurnID == "turn-gone" {
					gotCancel = true
				}
			}
		}
		if !gotStatus || !gotCancel {
			t.Fatalf("frames = %+v", sender.frames)
		}
	})
}
