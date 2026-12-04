package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"nhooyr.io/websocket"

	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

// How long a Node has to say hello, and how often it is asked to check in.
const (
	nodeHelloTimeout     = 20 * time.Second
	nodeHeartbeatSeconds = 15
)

// nodeRevokeCheck is how often an open control channel re-reads whether its
// credential is still valid. It is a variable so a test can shorten it.
var nodeRevokeCheck = 5 * time.Second

func (s *Server) handleNodeConnect(w http.ResponseWriter, r *http.Request) {
	if s.Nodes == nil || s.Store == nil {
		writeError(w, http.StatusNotImplemented, "node connections are disabled")
		return
	}
	principal, ok := remote.PrincipalFromContext(r.Context())
	if !ok || principal.Kind != remote.PrincipalDevice || strings.TrimSpace(principal.DeviceID) == "" {
		writeError(w, http.StatusForbidden, "paired device token required")
		return
	}
	deviceID := principal.DeviceID

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// A Node is a native client with no origin, and the credential above is
		// what authorizes the connection.
		InsecureSkipVerify: true,
	})
	if err != nil {
		return
	}
	conn.SetReadLimit(worker.MaxFrameBytes)
	defer conn.Close(websocket.StatusNormalClosure, "")

	ctx := r.Context()
	hello, err := readNodeHello(ctx, conn)
	if err != nil {
		refuseNode(ctx, conn, err)
		return
	}
	if err := s.recordNodeHello(ctx, deviceID, hello, time.Now().UnixMilli()); err != nil {
		refuseNode(ctx, conn, fmt.Errorf("record hello: %w", err))
		return
	}

	ack, err := worker.NewFrame("hello_ack", worker.HelloAck{
		Version:          worker.ProtocolVersion,
		HeartbeatSeconds: nodeHeartbeatSeconds,
		HubTime:          time.Now().UnixMilli(),
		RoutineNotify:    true,
	})
	if err != nil {
		refuseNode(ctx, conn, err)
		return
	}
	sender := node.NewSender(deviceID, conn)
	if err := sender.Send(ctx, ack); err != nil {
		return
	}

	if previous := s.Nodes.Attach(sender); previous != nil {
		previous.Close(websocket.StatusPolicyViolation, "replaced by a newer connection")
	}
	defer s.Nodes.Detach(sender)

	// Revocation has to reach a socket that is already open, or a machine the
	// operator has cut off keeps taking work.
	go s.watchNodeRevocation(ctx, deviceID, conn)

	// Presence is not worth dropping a working connection over: the device is
	// here either way, and the heartbeat below will try again.
	_ = s.Store.SetDeviceReachability(ctx, deviceID, store.ReachabilityOnline)
	defer func() {
		_ = s.Store.SetDeviceReachability(context.WithoutCancel(ctx), deviceID, store.ReachabilityOffline)
	}()

	cancels := newUnknownTurnCancels()
	s.serveNode(ctx, sender, conn, cancels)
}

type unknownTurnCancels struct {
	mu   sync.Mutex
	seen map[string]bool
}

func newUnknownTurnCancels() *unknownTurnCancels {
	return &unknownTurnCancels{seen: make(map[string]bool)}
}

// claim reports whether the caller is the first to refuse this turn on this
// connection, and records the refusal either way.
func (c *unknownTurnCancels) claim(turnID string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.seen[turnID] {
		return false
	}
	c.seen[turnID] = true
	return true
}

func (s *Server) watchNodeRevocation(ctx context.Context, deviceID string, conn *websocket.Conn) {
	ticker := time.NewTicker(nodeRevokeCheck)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			active, err := s.Store.DeviceActive(ctx, deviceID)
			if err != nil || !active {
				_ = conn.Close(websocket.StatusPolicyViolation, "device credential revoked")
				return
			}
		}
	}
}

// readNodeHello reads the opening frame. Anything else — a heartbeat, a stray
// frame, an older protocol — is a client that does not speak this channel.
func readNodeHello(ctx context.Context, conn *websocket.Conn) (worker.Hello, error) {
	readCtx, cancel := context.WithTimeout(ctx, nodeHelloTimeout)
	defer cancel()

	frame, err := node.ReadFrame(readCtx, conn)
	if err != nil {
		return worker.Hello{}, fmt.Errorf("read hello: %w", err)
	}
	if frame.Kind != "hello" {
		return worker.Hello{}, fmt.Errorf("expected hello, got %q", frame.Kind)
	}
	hello, err := node.Decode[worker.Hello](frame)
	if err != nil {
		return worker.Hello{}, err
	}
	if err := hello.Validate(); err != nil {
		return worker.Hello{}, err
	}
	return hello, nil
}

func (s *Server) recordNodeHello(ctx context.Context, deviceID string, hello worker.Hello, now int64) error {
	agents := make([]store.DeviceAgent, 0, len(hello.Agents))
	for _, agent := range hello.Agents {
		agents = append(agents, store.DeviceAgent{
			DeviceID:        deviceID,
			AgentID:         agent.ID,
			Name:            agent.Name,
			Kind:            agent.Kind,
			Family:          agent.Family,
			Transport:       agent.Transport,
			Installed:       agent.Installed,
			Available:       agent.Available,
			Version:         agent.Version,
			Reason:          agent.Reason,
			DefaultModel:    agent.DefaultModel,
			Models:          agent.Models,
			PermissionModes: agent.PermissionModes,
			IsDefault:       agent.IsDefault,
		})
	}
	capabilities, err := node.EncodeCapabilities(hello)
	if err != nil {
		return err
	}
	if err := s.Store.RecordDeviceHello(ctx, deviceID, store.Device{
		Label:        hello.Label,
		Platform:     hello.Platform,
		Arch:         hello.Arch,
		KinVersion:   hello.KinVersion,
		Capabilities: capabilities,
	}, agents, now); err != nil {
		return err
	}
	roots := make([]store.ReportedRoot, 0, len(hello.WorkspaceRoots))
	for _, root := range hello.WorkspaceRoots {
		roots = append(roots, store.ReportedRoot{
			Path:         root.Path,
			RemoteURL:    root.RemoteURL,
			RelativePath: root.RelativePath,
		})
	}
	return s.Store.RecordDeviceWorkspaceRoots(ctx, deviceID, roots, now)
}

// serveNode routes frames until the connection ends.
func (s *Server) serveNode(ctx context.Context, sender node.Sender, ws *websocket.Conn, cancels *unknownTurnCancels) {
	deviceID := sender.DeviceID()
	for {
		frame, err := node.ReadFrame(ctx, ws)
		if err != nil {
			return
		}
		switch frame.Kind {
		case "heartbeat":
			if _, err := node.Decode[worker.Heartbeat](frame); err != nil {
				continue
			}
			_ = s.Store.TouchDevice(ctx, deviceID, time.Now().UnixMilli())
		case "routine.notify":
			_ = s.handleRoutineNotify(ctx, sender, frame)
		default:
			_ = s.routeNodeFrame(ctx, sender, frame, cancels)
		}
	}
}

// routeNodeFrame hands a frame to whoever asked for it.
func (s *Server) routeNodeFrame(ctx context.Context, sender node.Sender, frame worker.Frame, cancels *unknownTurnCancels) error {
	if s.NodeFrames == nil {
		return fmt.Errorf("unhandled frame kind %q", frame.Kind)
	}
	err := s.NodeFrames(ctx, sender, frame)
	if errors.Is(err, node.ErrTurnUnknown) {
		s.cancelUnknownTurn(ctx, sender, frame, cancels)
	}
	return err
}

func (s *Server) cancelUnknownTurn(ctx context.Context, sender node.Sender, frame worker.Frame, cancels *unknownTurnCancels) {
	turnID := ""
	switch frame.Kind {
	case "turn.event":
		event, err := node.Decode[worker.TurnEvent](frame)
		if err != nil {
			return
		}
		turnID = event.TurnID
	case "turn.started":
		started, err := node.Decode[worker.TurnStarted](frame)
		if err != nil {
			return
		}
		turnID = started.TurnID
	case "turn.finish":
		finish, err := node.Decode[worker.TurnFinish](frame)
		if err != nil {
			return
		}
		turnID = finish.TurnID
	case "approval.request":
		request, err := node.Decode[worker.ApprovalRequest](frame)
		if err != nil || strings.TrimSpace(request.RequestID) == "" {
			return
		}
		status, err := worker.NewFrame("approval.status", worker.ApprovalStatus{
			RequestID: request.RequestID,
			Error:     "the hub is no longer running this turn",
		})
		if err != nil {
			return
		}
		writeCtx, cancelWrite := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancelWrite()
		_ = sender.Send(writeCtx, status)
		turnID = request.TurnID
	default:
		return
	}
	if strings.TrimSpace(turnID) == "" {
		return
	}
	if !cancels.claim(turnID) {
		return
	}
	cancel, err := worker.NewFrame("turn.cancel", worker.TurnCancel{
		TurnID: turnID,
		Reason: "the hub is no longer running this turn",
	})
	if err != nil {
		return
	}
	writeCtx, cancelCtx := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancelCtx()
	_ = sender.Send(writeCtx, cancel)
}

// refuseNode tells the Node why it is being turned away before closing. A Node
// logging "connection closed" with no reason is a support ticket.
func refuseNode(ctx context.Context, conn *websocket.Conn, cause error) {
	frame, err := worker.NewFrame("error", map[string]string{"error": cause.Error()})
	if err != nil {
		_ = conn.Close(websocket.StatusInternalError, "handshake failed")
		return
	}
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_ = node.WriteFrame(writeCtx, conn, frame)
	_ = conn.Close(websocket.StatusPolicyViolation, "handshake failed")
}
