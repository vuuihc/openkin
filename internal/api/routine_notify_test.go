package api

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"nhooyr.io/websocket"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/apns"
	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/notify"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

type routineTestDevices struct {
	mu    sync.Mutex
	devs  []store.PushDevice
	calls []string
}

func (d *routineTestDevices) ListPushDevices(context.Context) ([]store.PushDevice, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]store.PushDevice(nil), d.devs...), nil
}
func (d *routineTestDevices) ListPushDevicesForOwner(_ context.Context, owner string) ([]store.PushDevice, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.calls = append(d.calls, owner)
	return append([]store.PushDevice(nil), d.devs...), nil
}
func (d *routineTestDevices) MarkPushDeviceResult(context.Context, string, int64, string) error {
	return nil
}
func (d *routineTestDevices) DeletePushDeviceByToken(context.Context, string) error { return nil }
func (d *routineTestDevices) owners() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]string(nil), d.calls...)
}

type routineTestAPNs struct {
	mu          sync.Mutex
	notifs      []apns.Notification
	sendStarted chan struct{}
}

func newRoutineTestAPNs() *routineTestAPNs {
	return &routineTestAPNs{sendStarted: make(chan struct{}, 8)}
}
func (a *routineTestAPNs) Configured() bool { return true }
func (a *routineTestAPNs) Send(_ context.Context, _ string, _ apns.Environment, n apns.Notification) apns.Result {
	a.mu.Lock()
	a.notifs = append(a.notifs, n)
	a.mu.Unlock()
	a.sendStarted <- struct{}{}
	return apns.Result{OK: true}
}
func (a *routineTestAPNs) notifications() []apns.Notification {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]apns.Notification(nil), a.notifs...)
}
func (a *routineTestAPNs) wait(t *testing.T, n int) []apns.Notification {
	t.Helper()
	awaitUntil(t, 5*time.Second, "apns notifications", func() bool { return len(a.notifications()) >= n })
	return a.notifications()
}

type routineTestSender struct {
	deviceID string
	gen      uint64
	mu       sync.Mutex
	frames   []worker.Frame
}

func (s *routineTestSender) DeviceID() string                   { return s.deviceID }
func (s *routineTestSender) Generation() uint64                 { return s.gen }
func (s *routineTestSender) Close(websocket.StatusCode, string) {}
func (s *routineTestSender) Send(_ context.Context, frame worker.Frame) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.frames = append(s.frames, frame)
	return nil
}
func (s *routineTestSender) sent() []worker.Frame {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]worker.Frame(nil), s.frames...)
}

func setupRoutineNotifyHub(t *testing.T) (*Server, string, *routineTestAPNs, *routineTestDevices) {
	t.Helper()
	s, master := newTestServer(t)
	s.Nodes = node.NewConnections(nil)
	apnsFake := newRoutineTestAPNs()
	devices := &routineTestDevices{devs: []store.PushDevice{{ID: "phone-1", Token: "tok-1", Environment: string(apns.Sandbox)}}}
	s.Notify = &notify.Sender{
		Store: s.Store, Devices: devices, APNs: apnsFake,
		OwnerAccount: func(context.Context) (string, error) { return "operator-1", nil },
	}
	return s, master, apnsFake, devices
}

func routineReportFrame(t *testing.T, ev worker.RoutineNotify) worker.Frame {
	t.Helper()
	f, err := worker.NewFrame("routine.notify", ev)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestRoutineNotifyWireFlows(t *testing.T) {
	startNodeWire := func(t *testing.T, hubURL, token string) (node.WriteFunc, worker.HelloAck, chan worker.Frame) {
		t.Helper()
		sendCh, acks, frames := make(chan node.WriteFunc, 1), make(chan worker.HelloAck, 1), make(chan worker.Frame, 8)
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		go func() {
			_ = node.Run(ctx, node.ClientConfig{
				HubURL: hubURL, Token: token, Hello: helloFunc(testHello()),
				OnReady: func(s node.WriteFunc) {
					if s != nil {
						sendCh <- s
					}
				},
				OnHelloAck: func(a worker.HelloAck) { acks <- a },
				OnFrame:    func(_ context.Context, f worker.Frame) error { frames <- f; return nil },
			})
		}()
		var send node.WriteFunc
		var ack worker.HelloAck
		select {
		case ack = <-acks:
		case <-time.After(5 * time.Second):
			t.Fatal("no hello ack")
		}
		select {
		case send = <-sendCh:
		case <-time.After(5 * time.Second):
			t.Fatal("node not ready")
		}
		return send, ack, frames
	}

	nextFrame := func(t *testing.T, frames chan worker.Frame) worker.Frame {
		t.Helper()
		select {
		case f := <-frames:
			return f
		case <-time.After(5 * time.Second):
			t.Fatal("no frame arrived")
			return worker.Frame{}
		}
	}

	t.Run("end to end report, dedupe replay, and disabled alert link", func(t *testing.T) {
		s, master, apnsFake, devices := setupRoutineNotifyHub(t)
		hub := httptest.NewServer(s.Handler())
		defer hub.Close()
		tok, devID := pairDevice(t, s.Handler(), master)
		send, ack, frames := startNodeWire(t, hub.URL, tok)
		if !ack.RoutineNotify {
			t.Fatal("hub did not advertise routine.notify")
		}

		report := routineReportFrame(t, worker.RoutineNotify{
			Event: worker.RoutineEventReport, EventID: "task-1", TaskID: "task-1", Title: "Routine report", Body: "body",
		})
		for range 2 {
			if err := send(t.Context(), report); err != nil {
				t.Fatal(err)
			}
			if f := nextFrame(t, frames); f.Kind != "routine.notify.ack" {
				t.Fatalf("got %q, want ack", f.Kind)
			}
		}
		sent := apnsFake.wait(t, 1)
		time.Sleep(80 * time.Millisecond)
		if len(apnsFake.notifications()) != 1 || sent[0].URL != "/tasks/task-1?device="+url.PathEscape(devID) ||
			sent[0].Kind != "routine" || sent[0].ID != "task-1" {
			t.Fatalf("sent=%+v", apnsFake.notifications())
		}
		if owners := devices.owners(); len(owners) != 1 || owners[0] != "operator-1" {
			t.Fatalf("owners=%v", owners)
		}

		alert := routineReportFrame(t, worker.RoutineNotify{
			Event: worker.RoutineEventDisabled, EventID: "rt-1", RoutineID: "rt-1", Title: "Disabled", Body: "failures",
		})
		if err := send(t.Context(), alert); err != nil {
			t.Fatal(err)
		}
		if f := nextFrame(t, frames); f.Kind != "routine.notify.ack" {
			t.Fatalf("got %q, want ack", f.Kind)
		}
		sent = apnsFake.wait(t, 2)
		if sent[1].URL != "/routines?device="+devID {
			t.Fatalf("disabled url=%q", sent[1].URL)
		}
	})

	t.Run("rejects malformed input and revoked device", func(t *testing.T) {
		s, master, apnsFake, _ := setupRoutineNotifyHub(t)
		hub := httptest.NewServer(s.Handler())
		defer hub.Close()
		tok, devID := pairDevice(t, s.Handler(), master)
		send, _, frames := startNodeWire(t, hub.URL, tok)

		bad := routineReportFrame(t, worker.RoutineNotify{Event: "banner", EventID: "x"})
		if err := send(t.Context(), bad); err != nil {
			t.Fatal(err)
		}
		select {
		case f := <-frames:
			t.Fatalf("unexpected frame %q", f.Kind)
		case <-time.After(100 * time.Millisecond):
		}

		if err := s.Store.RevokeDeviceCredential(t.Context(), devID, time.Now().UnixMilli()); err != nil {
			t.Fatal(err)
		}
		rep := routineReportFrame(t, worker.RoutineNotify{Event: worker.RoutineEventReport, EventID: "task-1", TaskID: "task-1", Title: "R"})
		if err := send(t.Context(), rep); err != nil {
			t.Fatal(err)
		}
		time.Sleep(100 * time.Millisecond)
		if got := apnsFake.notifications(); len(got) != 0 {
			t.Fatalf("unexpected APNs sends: %d", len(got))
		}
	})
}

func TestRoutineNotifyHandlerGuardsAndSaturation(t *testing.T) {
	setup := func(t *testing.T) (*Server, string, *routineTestAPNs, *routineTestSender) {
		t.Helper()
		s, master, apnsFake, _ := setupRoutineNotifyHub(t)
		_, devID := pairDevice(t, s.Handler(), master)
		if err := s.Store.RecordDeviceHello(t.Context(), devID, store.Device{Label: "node"}, nil, time.Now().UnixMilli()); err != nil {
			t.Fatal(err)
		}
		cur := &routineTestSender{deviceID: devID, gen: 42}
		s.Nodes.Attach(cur)
		return s, devID, apnsFake, cur
	}
	sampleFrame := func(t *testing.T) worker.Frame {
		return routineReportFrame(t, worker.RoutineNotify{Event: worker.RoutineEventReport, EventID: "task-1", TaskID: "task-1", Title: "R"})
	}

	t.Run("current connection accepts and replays ack once", func(t *testing.T) {
		s, _, apnsFake, cur := setup(t)
		stale := &routineTestSender{deviceID: cur.deviceID, gen: 41}
		if err := s.handleRoutineNotify(t.Context(), stale, sampleFrame(t)); err == nil || len(stale.sent()) != 0 {
			t.Fatalf("stale accepted: err=%v sent=%v", err, stale.sent())
		}
		f := sampleFrame(t)
		if err := s.handleRoutineNotify(t.Context(), cur, f); err != nil {
			t.Fatal(err)
		}
		if err := s.handleRoutineNotify(t.Context(), cur, f); err != nil {
			t.Fatal(err)
		}
		apnsFake.wait(t, 1)
		time.Sleep(20 * time.Millisecond)
		acks := cur.sent()
		if len(apnsFake.notifications()) != 1 || len(acks) != 2 || acks[0].Kind != "routine.notify.ack" || acks[1].Kind != "routine.notify.ack" {
			t.Fatalf("notifs=%d acks=%v", len(apnsFake.notifications()), acks)
		}
	})

	t.Run("fails closed on lookup error, revoked device, or nil notifier", func(t *testing.T) {
		s1, _, apns1, cur1 := setup(t)
		_ = s1.Store.Close()
		if err := s1.handleRoutineNotify(t.Context(), cur1, sampleFrame(t)); err != nil || len(cur1.sent()) != 0 || len(apns1.notifications()) != 0 {
			t.Fatalf("store error leaked: err=%v sent=%v", err, cur1.sent())
		}

		s2, devID2, apns2, cur2 := setup(t)
		if err := s2.Store.RevokeDeviceCredential(t.Context(), devID2, time.Now().UnixMilli()); err != nil {
			t.Fatal(err)
		}
		if err := s2.handleRoutineNotify(t.Context(), cur2, sampleFrame(t)); err != nil || len(cur2.sent()) != 0 || len(apns2.notifications()) != 0 {
			t.Fatalf("revoked leaked: err=%v sent=%v", err, cur2.sent())
		}

		s3, _, _, cur3 := setup(t)
		s3.Notify = nil
		if err := s3.handleRoutineNotify(t.Context(), cur3, sampleFrame(t)); err == nil || len(cur3.sent()) != 0 {
			t.Fatalf("nil notifier err=%v sent=%v", err, cur3.sent())
		}
	})

	t.Run("dispatch saturation refuses without consuming dedupe and retries without reconnect", func(t *testing.T) {
		s, devID, _, cur := setup(t)
		s.routineNotifyDispatchOnce.Do(func() { s.routineNotifyDispatch = make(chan struct{}, 1) })
		if !s.reserveRoutineDispatch() || s.reserveRoutineDispatch() {
			t.Fatal("slot pool failed")
		}
		s.releaseRoutineDispatch()
		if !s.reserveRoutineDispatch() {
			t.Fatal("slot did not return")
		}
		if err := s.handleRoutineNotify(t.Context(), cur, sampleFrame(t)); err == nil || len(cur.sent()) != 0 {
			t.Fatalf("saturated accepted: err=%v sent=%v", err, cur.sent())
		}
		s.releaseRoutineDispatch()
		if !s.routineNotifyDedupeState().claim(devID, "task-1") {
			t.Fatal("saturated fan-out consumed dedupe claim")
		}
	})
}

func TestRoutineNotifyEngineIntegration(t *testing.T) {
	startForwarder := func(t *testing.T, hubURL, token string, forwarder *node.RoutineNotifyForwarder) {
		t.Helper()
		ready := make(chan struct{}, 1)
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		go func() {
			_ = node.Run(ctx, node.ClientConfig{
				HubURL: hubURL, Token: token, Hello: helloFunc(testHello()),
				OnHelloAck: func(ack worker.HelloAck) { forwarder.SetSupported(ack.RoutineNotify) },
				OnReady: func(send node.WriteFunc) {
					forwarder.SetSender(send)
					select {
					case ready <- struct{}{}:
					default:
					}
				},
				OnFrame: func(_ context.Context, f worker.Frame) error {
					if f.Kind == "routine.notify.ack" {
						forwarder.HandleAck(f)
					}
					return nil
				},
			})
		}()
		select {
		case <-ready:
		case <-time.After(5 * time.Second):
			t.Fatal("forwarder never ready")
		}
	}

	t.Run("retry after hub saturation without reconnect", func(t *testing.T) {
		hubS, master, apnsFake, _ := setupRoutineNotifyHub(t)
		hubS.routineNotifyDispatchOnce.Do(func() { hubS.routineNotifyDispatch = make(chan struct{}, 1) })
		if !hubS.reserveRoutineDispatch() {
			t.Fatal("could not saturate")
		}
		hub := httptest.NewServer(hubS.Handler())
		defer hub.Close()
		tok, devID := pairDevice(t, hubS.Handler(), master)
		fwd := node.NewRoutineNotifyForwarder(nil)
		defer fwd.Close()
		startForwarder(t, hub.URL, tok, fwd)
		if err := fwd.Send(t.Context(), notify.RoutineEvent{Event: "report", TaskID: "task-1"}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(150 * time.Millisecond)
		if len(apnsFake.notifications()) != 0 {
			t.Fatal("delivered while saturated")
		}
		before, _ := hubS.Nodes.Get(devID)
		hubS.releaseRoutineDispatch()
		select {
		case <-apnsFake.sendStarted:
		case <-time.After(8 * time.Second):
			t.Fatal("no retry after recovery")
		}
		if after, err := hubS.Nodes.Get(devID); err != nil || after.Generation() != before.Generation() || len(apnsFake.notifications()) != 1 {
			t.Fatalf("after=%+v err=%v notifs=%d", after, err, len(apnsFake.notifications()))
		}
	})

	t.Run("noteworthy, silent, and circuit breaker runs", func(t *testing.T) {
		for _, tc := range []struct {
			name      string
			result    string
			isError   bool
			consec    int
			wantKind  string
			wantCount int
		}{
			{"noteworthy report", "done\nTLDR: auth middleware touched\nnoteworthy: true\n", false, 0, "routine", 1},
			{"silent run stays local", "TLDR: 0 new PRs\nnoteworthy: false\n", false, 0, "", 0},
			{"circuit breaker disabled alert", "boom", true, store.RoutineMaxConsecFailures - 1, "routine", 1},
		} {
			t.Run(tc.name, func(t *testing.T) {
				hubS, master, apnsFake, _ := setupRoutineNotifyHub(t)
				hub := httptest.NewServer(hubS.Handler())
				defer hub.Close()
				tok, devID := pairDevice(t, hubS.Handler(), master)

				nodeStore, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = nodeStore.Close() })
				now := time.Now().UnixMilli()
				if err := nodeStore.InsertRoutine(t.Context(), store.Routine{
					ID: "r1", Cwd: t.TempDir(), Agent: "claude-code", Prompt: "check",
					IntervalSecs: 60, Enabled: true, NextDueAt: now, CreatedAt: now, Title: "PRs",
					ConsecFailures: tc.consec,
				}); err != nil {
					t.Fatal(err)
				}
				fwd := node.NewRoutineNotifyForwarder(nil)
				defer fwd.Close()
				payload, _ := json.Marshal(map[string]any{"text": tc.result, "is_error": tc.isError})
				eng := task.NewEngineFromAdapters(nodeStore, map[string]adapter.Adapter{
					"claude-code": &testAdapter{events: []adapter.Event{{Type: "result", Payload: payload}}},
				}, task.NewBus(), 4)
				defer eng.Close()
				eng.SetNotifier(&notify.Sender{
					RoutineForward: func(ctx context.Context, ev notify.RoutineEvent) { _ = fwd.Send(ctx, ev) },
				})
				startForwarder(t, hub.URL, tok, fwd)

				created, err := eng.Create(t.Context(), task.CreateRequest{
					Agent: "claude-code", Cwd: t.TempDir(), Prompt: "p", RoutineID: "r1",
				})
				if err != nil {
					t.Fatal(err)
				}
				if tc.wantCount == 0 {
					awaitUntil(t, 3*time.Second, "silent task finished", func() bool {
						got, err := nodeStore.GetTask(t.Context(), created.ID)
						return err == nil && got.Status == task.StatusSucceeded
					})
					time.Sleep(100 * time.Millisecond)
					if got := apnsFake.notifications(); len(got) != 0 {
						t.Fatalf("silent run sent %d notifications", len(got))
					}
					return
				}
				sent := apnsFake.wait(t, 1)
				if tc.isError {
					if sent[0].URL != "/routines?device="+devID || sent[0].Kind != tc.wantKind || sent[0].ID != "r1" {
						t.Fatalf("breaker notif = %+v", sent[0])
					}
				} else {
					wantURL := "/tasks/" + url.PathEscape(created.ID) + "?device=" + url.PathEscape(devID)
					if sent[0].URL != wantURL || sent[0].Kind != tc.wantKind || sent[0].ID != created.ID {
						t.Fatalf("report notif = %+v", sent[0])
					}
				}
			})
		}
	})
}
