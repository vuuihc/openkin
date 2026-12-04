package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"nhooyr.io/websocket"

	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

func nodeTestServer(t *testing.T) (*Server, string, *node.Connections) {
	t.Helper()
	s, master := newTestServer(t)
	conns := node.NewConnections(nil)
	s.Nodes = conns
	return s, master, conns
}

func startNode(t *testing.T, hubURL, token string) context.CancelFunc {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go func() {
		_ = node.Run(ctx, node.ClientConfig{
			HubURL: hubURL, Token: token, Hello: helloFunc(testHello()),
			OnFrame: func(context.Context, worker.Frame) error { return nil },
			Warn:    func(format string, args ...any) { t.Logf("node: "+format, args...) },
		})
	}()
	return cancel
}

func awaitDevice(t *testing.T, s *Server, deviceID string, want func(store.Device) bool) store.Device {
	t.Helper()
	var got store.Device
	awaitUntil(t, 5*time.Second, "device state", func() bool {
		d, err := s.Store.GetDevice(t.Context(), deviceID)
		if err == nil && want(d) {
			got = d
			return true
		}
		return false
	})
	return got
}

func TestNodeChannelLifecycleAndRevocation(t *testing.T) {
	t.Run("records metadata, ignores WorkerID, marks offline on stop", func(t *testing.T) {
		s, master, conns := nodeTestServer(t)
		hub := httptest.NewServer(s.Handler())
		defer hub.Close()

		tok, deviceID := pairDevice(t, s.Handler(), master)
		stop := startNode(t, hub.URL, tok)

		device := awaitDevice(t, s, deviceID, func(d store.Device) bool {
			return d.Reachability == store.ReachabilityOnline && d.Label == "studio"
		})
		caps := node.DecodeCapabilities(device.Capabilities)
		if device.Platform != "darwin" || device.Arch != "arm64" || device.KinVersion != "test" || device.Role != "node" ||
			len(caps.WorkspaceRoots) != 1 || caps.WorkspaceRoots[0].Path != "/code/kin" || caps.MaxConcurrent != 4 {
			t.Fatalf("device=%+v caps=%+v", device, caps)
		}
		if _, err := s.Store.GetDevice(t.Context(), "studio"); !errors.Is(err, store.ErrDeviceNotFound) {
			t.Fatalf("WorkerID leaked as device ID: %v", err)
		}
		agents, err := s.Store.ListDeviceAgents(t.Context(), deviceID)
		if err != nil || len(agents) != 2 {
			t.Fatalf("agents=%+v err=%v", agents, err)
		}
		awaitConnected(t, conns, deviceID)

		stop()
		awaitDevice(t, s, deviceID, func(d store.Device) bool { return d.Reachability == store.ReachabilityOffline })
		awaitUntil(t, 5*time.Second, "connection closed", func() bool { return !conns.Connected(deviceID) })
	})

	t.Run("keeps valid device and drops revoked device", func(t *testing.T) {
		restore := nodeRevokeCheck
		nodeRevokeCheck = 15 * time.Millisecond
		defer func() { nodeRevokeCheck = restore }()

		s, master, conns := nodeTestServer(t)
		hub := httptest.NewServer(s.Handler())
		defer hub.Close()
		tok, deviceID := pairDevice(t, s.Handler(), master)
		startNode(t, hub.URL, tok)
		awaitDevice(t, s, deviceID, func(d store.Device) bool { return d.Reachability == store.ReachabilityOnline })

		time.Sleep(80 * time.Millisecond)
		if !conns.Connected(deviceID) {
			t.Fatal("valid device dropped")
		}

		if err := s.Store.RevokeDeviceCredential(t.Context(), deviceID, time.Now().UnixMilli()); err != nil {
			t.Fatal(err)
		}
		awaitDevice(t, s, deviceID, func(d store.Device) bool { return d.Reachability == store.ReachabilityOffline })
		awaitUntil(t, 5*time.Second, "revoked connection dropped", func() bool { return !conns.Connected(deviceID) })
		if _, err := s.Store.AuthenticateDevice(t.Context(), remote.HashToken(tok), time.Now().UnixMilli()); err == nil {
			t.Fatal("revoked device still authenticates")
		}
	})
}

func TestNodeChannelAuthHandshakeAndRouting(t *testing.T) {
	s, master, conns := nodeTestServer(t)
	routed := make(chan worker.Frame, 4)
	s.NodeFrames = func(_ context.Context, sender node.Sender, frame worker.Frame) error {
		if sender == nil || sender.DeviceID() == "" {
			t.Error("routed without device")
		}
		routed <- frame
		return nil
	}
	hub := httptest.NewServer(s.Handler())
	defer hub.Close()
	wsURL := "ws" + hub.URL[len("http"):] + node.Path
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// Master token -> 403; no credential -> 401.
	for _, tc := range []struct {
		hdr  http.Header
		want int
	}{
		{http.Header{"Authorization": []string{"Bearer " + master}}, http.StatusForbidden},
		{nil, http.StatusUnauthorized},
	} {
		conn, resp, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: tc.hdr})
		if err == nil {
			conn.Close(websocket.StatusNormalClosure, "")
			t.Fatalf("unexpected dial success for %d", tc.want)
		}
		if resp == nil || resp.StatusCode != tc.want {
			t.Fatalf("status=%v want %d", resp, tc.want)
		}
	}

	deviceToken, deviceID := pairDevice(t, s.Handler(), master)
	dialDevice := func() *websocket.Conn {
		ws, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
			HTTPHeader: http.Header{"Authorization": []string{"Bearer " + deviceToken}},
		})
		if err != nil {
			t.Fatal(err)
		}
		return ws
	}

	// Bad hello protocol version returns error frame and leaves device untouched.
	badConn := dialDevice()
	badHello := testHello()
	badHello.Version = worker.ProtocolVersion + 1
	fBad, _ := worker.NewFrame("hello", badHello)
	if err := node.WriteFrame(ctx, badConn, fBad); err != nil {
		t.Fatal(err)
	}
	if reply, err := node.ReadFrame(ctx, badConn); err != nil || reply.Kind != "error" {
		t.Fatalf("bad hello reply = %+v err=%v", reply, err)
	}
	_ = badConn.Close(websocket.StatusNormalClosure, "")
	if dev, err := s.Store.GetDevice(ctx, deviceID); err != nil || dev.Reachability != store.ReachabilityUnknown {
		t.Fatalf("bad hello mutated device: %+v err=%v", dev, err)
	}

	// Valid handshake routes frames both ways.
	ws := dialDevice()
	defer ws.Close(websocket.StatusNormalClosure, "")
	fGood, _ := worker.NewFrame("hello", testHello())
	if err := node.WriteFrame(ctx, ws, fGood); err != nil {
		t.Fatal(err)
	}
	if ack, err := node.ReadFrame(ctx, ws); err != nil || ack.Kind != "hello_ack" {
		t.Fatalf("ack=%+v err=%v", ack, err)
	}
	up, _ := worker.NewFrame("turn.finish", worker.TurnFinish{TurnID: "t1", Status: worker.TurnOK})
	if err := node.WriteFrame(ctx, ws, up); err != nil {
		t.Fatal(err)
	}
	got := <-routed
	if payload, err := node.Decode[worker.TurnFinish](got); err != nil || got.Kind != "turn.finish" || payload.TurnID != "t1" {
		t.Fatalf("routed = %+v (%+v) err=%v", got, payload, err)
	}
	down, _ := worker.NewFrame("turn.cancel", worker.TurnCancel{TurnID: "t1"})
	if err := conns.Send(ctx, deviceID, down); err != nil {
		t.Fatal(err)
	}
	if read, err := node.ReadFrame(ctx, ws); err != nil || read.Kind != "turn.cancel" {
		t.Fatalf("pushed = %+v err=%v", read, err)
	}
}
