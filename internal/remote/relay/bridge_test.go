package relay

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"nhooyr.io/websocket"
)

type fakeRelay struct {
	idle, hold time.Duration
	mu         sync.Mutex
	kinds      []string
	accepted   []time.Time
	srv        *httptest.Server
}

func newFakeRelay(t *testing.T, idle, hold time.Duration) *fakeRelay {
	t.Helper()
	f := &fakeRelay{idle: idle, hold: hold}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close(websocket.StatusNormalClosure, "done")
		f.mu.Lock()
		f.accepted = append(f.accepted, time.Now())
		f.mu.Unlock()
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		if f.hold > 0 {
			go func() { time.Sleep(f.hold); cancel(); _ = c.CloseNow() }()
		}
		for {
			readCtx, cancelRead := context.WithTimeout(ctx, f.idle)
			_, msg, err := c.Read(readCtx)
			cancelRead()
			if err != nil {
				return
			}
			var frame envelope
			if json.Unmarshal(msg, &frame) == nil {
				f.mu.Lock()
				f.kinds = append(f.kinds, frame.Kind)
				f.mu.Unlock()
			}
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeRelay) snapshot() ([]string, []time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.kinds...), append([]time.Time(nil), f.accepted...)
}

func TestBridgeConfigPersistenceAndURLs(t *testing.T) {
	b := NewBridge("wss://relay.example.com/path", "room-1", "http://127.0.0.1:7777")
	ws, err := url.Parse(b.wsURL())
	if err != nil || b.room != "room-1" || b.localBase != "http://127.0.0.1:7777" || b.relayKey == "" ||
		b.keepaliveEvery != keepaliveInterval || b.healthyAfter != healthyGeneration ||
		b.ConnectURL() != "https://relay.example.com/path?room=room-1" ||
		!strings.Contains(b.ConnectURLWithKey(), "key=") ||
		ws.Query().Get("key") != b.relayKey || ws.Query().Get("role") != "daemon" {
		t.Fatalf("unexpected bridge/URLs: %+v ws=%v err=%v", b, ws, err)
	}

	dir := t.TempDir()
	first, err := NewPersistentBridge("wss://relay.example.com", dir, "http://127.0.0.1:7777")
	second, err2 := NewPersistentBridge("wss://relay.example.com", dir, "http://127.0.0.1:7777")
	info, err3 := os.Stat(filepath.Join(dir, "relay", "credentials.json"))
	if err != nil || err2 != nil || err3 != nil || first.room != second.room || first.relayKey != second.relayKey || info.Mode().Perm() != 0o600 {
		t.Fatalf("persistence failed: %v %v %v", err, err2, err3)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := NewBridge("ftp://relay.example.com", "room", "http://127.0.0.1:7777").Run(ctx); err == nil {
		t.Fatal("accepted malformed URL")
	}
}

func TestBridgeKeepaliveAndBackoffReset(t *testing.T) {
	const idle = 250 * time.Millisecond
	f := newFakeRelay(t, idle, 0)
	b := NewBridge(f.srv.URL, "room-1", "http://127.0.0.1:7777")
	b.keepaliveEvery = 50 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	go func() { _ = b.Run(ctx) }()
	time.Sleep(5 * idle)
	kinds, accepted := f.snapshot()
	pings := 0
	for _, k := range kinds {
		if k == "ping" {
			pings++
		}
	}
	if len(accepted) != 1 || len(kinds) == 0 || kinds[0] != "hello" || pings < 4 || !b.Connected() {
		t.Fatalf("keepalive failed: gen=%d kinds=%v pings=%d connected=%v", len(accepted), kinds, pings, b.Connected())
	}
	cancel()

	const hold, cycles = 120 * time.Millisecond, 4
	f2 := newFakeRelay(t, time.Second, hold)
	b2 := NewBridge(f2.srv.URL, "room-1", "http://127.0.0.1:7777")
	b2.keepaliveEvery, b2.healthyAfter = 20*time.Millisecond, 50*time.Millisecond
	ctx2, cancel2 := context.WithCancel(context.Background())
	defer cancel2()
	go func() { _ = b2.Run(ctx2) }()

	deadline := time.Now().Add(time.Duration(cycles) * (hold + minReconnectDelay + 250*time.Millisecond))
	for {
		if _, acc := f2.snapshot(); len(acc) > cycles {
			break
		}
		if time.Now().After(deadline) {
			_, acc := f2.snapshot()
			t.Fatalf("generations = %d, want > %d", len(acc), cycles)
		}
		time.Sleep(20 * time.Millisecond)
	}
	_, acc := f2.snapshot()
	for i := 1; i < len(acc); i++ {
		if gap := acc[i].Sub(acc[i-1]); gap > 900*time.Millisecond {
			t.Fatalf("reconnect gap %d = %v", i, gap)
		}
	}
}

func TestBridgeLocalRequestAndDecompression(t *testing.T) {
	req, err := newLocalRequest(context.Background(), "http://127.0.0.1:7777", requestData{
		Method: http.MethodPost, Path: "/api/tasks",
		Headers: map[string]string{
			"authorization": "Bearer device-token", "content-type": "application/json",
			"accept-encoding": "gzip", "connection": "keep-alive", "content-length": "2",
		},
	}, []byte("{}"))
	if err != nil || req.Header.Get("Authorization") != "Bearer device-token" || req.Header.Get("Content-Type") != "application/json" {
		t.Fatalf("req=%v err=%v", req, err)
	}
	for _, dropped := range []string{"Accept-Encoding", "Connection", "Content-Length"} {
		if req.Header.Get(dropped) != "" {
			t.Fatalf("%s not dropped", dropped)
		}
	}

	const jsonPayload = `{"device_id":"d","token":"t","label":"Kin"}`
	const docPayload = `<script type="module" crossorigin src="/assets/index-abc.js"></script>`
	r := chi.NewRouter()
	r.Use(middleware.Compress(5))
	r.Get("/api/pairing/exchange", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(jsonPayload))
	})
	r.Get("/", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(docPayload))
	})
	r.Get("/manual-gzip", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			w.Header().Set("Content-Encoding", "gzip")
			gz := gzip.NewWriter(w)
			_, _ = gz.Write([]byte(`{"ok":true}`))
			_ = gz.Close()
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	chiSrv := httptest.NewServer(r)
	defer chiSrv.Close()

	ctrlReq, _ := http.NewRequest(http.MethodGet, chiSrv.URL+"/api/pairing/exchange", nil)
	ctrlReq.Header.Set("Accept-Encoding", "gzip")
	ctrlResp, _ := chiSrv.Client().Do(ctrlReq)
	ctrlBody, _ := io.ReadAll(ctrlResp.Body)
	_ = ctrlResp.Body.Close()
	if ctrlResp.Header.Get("Content-Encoding") != "gzip" || !bytes.HasPrefix(ctrlBody, []byte{0x1f, 0x8b}) {
		t.Fatalf("control not gzipped: enc=%q", ctrlResp.Header.Get("Content-Encoding"))
	}

	b := NewBridge("wss://relay.example.com", "room-1", "http://127.0.0.1:7777")
	for _, tc := range []struct{ path, want string }{
		{"/manual-gzip", `{"ok":true}`},
		{"/api/pairing/exchange", jsonPayload},
		{"/", docPayload},
	} {
		lReq, _ := newLocalRequest(context.Background(), chiSrv.URL, requestData{
			Method: http.MethodGet, Path: tc.path, Headers: map[string]string{"accept-encoding": "gzip, deflate, br"},
		}, nil)
		resp, err := chiSrv.Client().Do(lReq)
		if err != nil {
			t.Fatal(err)
		}
		headers, body, err := b.relayResponse(resp)
		_ = resp.Body.Close()
		if err != nil || string(body) != tc.want || headers["Content-Encoding"] != "" {
			t.Fatalf("%s: err=%v body=%q headers=%v", tc.path, err, body, headers)
		}
	}

	// Uncompressed console document & JSON keep validators and headers untouched.
	plainSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("ETag", `"json-1"`)
			_, _ = w.Write([]byte(`{"path":"/assets/not-a-document.js"}`))
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("ETag", `"doc-1"`)
		w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		_, _ = w.Write([]byte(docPayload))
	}))
	defer plainSrv.Close()
	for _, tc := range []struct {
		path, wantBody, wantCT, wantETag string
		wantValidators                   bool
	}{
		{"/", docPayload, "text/html; charset=utf-8", `"doc-1"`, true},
		{"/api/thing", `{"path":"/assets/not-a-document.js"}`, "application/json", `"json-1"`, false},
	} {
		resp, _ := plainSrv.Client().Get(plainSrv.URL + tc.path)
		h, body, err := b.relayResponse(resp)
		_ = resp.Body.Close()
		if err != nil || string(body) != tc.wantBody || h["Content-Type"] != tc.wantCT || h["ETag"] != tc.wantETag ||
			(tc.wantValidators && (h["Cache-Control"] != "no-cache" || h["Last-Modified"] == "")) {
			t.Fatalf("%s: err=%v body=%q headers=%v", tc.path, err, body, h)
		}
	}
}
