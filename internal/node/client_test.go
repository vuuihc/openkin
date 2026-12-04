package node

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"nhooyr.io/websocket"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func quietHello() worker.Hello {
	return worker.Hello{
		Version: worker.ProtocolVersion, WorkerID: "test", Label: "test",
		Agents: []worker.Agent{{ID: "claude-code", Installed: true, Available: true}}, MaxConcurrent: 4,
	}
}

func startWSHub(t *testing.T, fn func(context.Context, *websocket.Conn, worker.Hello)) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer c.Close(websocket.StatusNormalClosure, "")
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		frame, err := ReadFrame(ctx, c)
		if err != nil {
			return
		}
		hello, err := Decode[worker.Hello](frame)
		if err != nil {
			return
		}
		fn(ctx, c, hello)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func TestClientRetryRefusalHeartbeatAndRefresh(t *testing.T) {
	t.Run("retries with backoff on dial error", func(t *testing.T) {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		url := "http://" + ln.Addr().String()
		_ = ln.Close()

		var mu sync.Mutex
		attempts := 0
		ctx, cancel := context.WithTimeout(context.Background(), 2500*time.Millisecond)
		defer cancel()
		err = Run(ctx, ClientConfig{
			HubURL: url, Token: "irrelevant", Hello: quietHello,
			Warn: func(string, ...any) { mu.Lock(); attempts++; mu.Unlock() },
		})
		mu.Lock()
		defer mu.Unlock()
		if !errors.Is(err, context.DeadlineExceeded) || attempts < 2 || attempts > 3 {
			t.Fatalf("err=%v attempts=%d", err, attempts)
		}
	})

	t.Run("returns hub refusal", func(t *testing.T) {
		hubURL := startWSHub(t, func(ctx context.Context, c *websocket.Conn, _ worker.Hello) {
			_ = WriteFrame(ctx, c, mustFrame(t, "error", map[string]string{"error": "this hub is full"}))
		})
		if err := RunOnce(context.Background(), ClientConfig{HubURL: hubURL, Token: "t", Hello: quietHello}); err == nil || !strings.Contains(err.Error(), "this hub is full") {
			t.Fatalf("err = %v", err)
		}
	})

	t.Run("sends heartbeats", func(t *testing.T) {
		beats := make(chan worker.Heartbeat, 4)
		hubURL := startWSHub(t, func(ctx context.Context, c *websocket.Conn, _ worker.Hello) {
			_ = WriteFrame(ctx, c, mustFrame(t, "hello_ack", worker.HelloAck{
				Version: worker.ProtocolVersion, HeartbeatSeconds: 1, HubTime: time.Now().UnixMilli(),
			}))
			for {
				f, err := ReadFrame(ctx, c)
				if err != nil {
					return
				}
				if f.Kind == "heartbeat" {
					if b, err := Decode[worker.Heartbeat](f); err == nil {
						select {
						case beats <- b:
						default:
						}
					}
				}
			}
		})
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		go func() { _ = RunOnce(ctx, ClientConfig{HubURL: hubURL, Token: "t", Hello: quietHello}) }()

		select {
		case beat := <-beats:
			if beat.WorkerID != "test" || beat.At <= 0 {
				t.Fatalf("beat = %+v", beat)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("missing heartbeat")
		}
	})

	t.Run("announces fresh hello on refresh", func(t *testing.T) {
		hellos := make(chan worker.Hello, 4)
		hubURL := startWSHub(t, func(ctx context.Context, c *websocket.Conn, hello worker.Hello) {
			select {
			case hellos <- hello:
			default:
			}
			_ = WriteFrame(ctx, c, mustFrame(t, "hello_ack", worker.HelloAck{
				Version: worker.ProtocolVersion, HeartbeatSeconds: 30, HubTime: time.Now().UnixMilli(),
			}))
			for {
				if _, err := ReadFrame(ctx, c); err != nil {
					return
				}
			}
		})
		var current atomic.Value
		current.Store("opencode")
		refresh := make(chan struct{}, 1)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		go func() {
			_ = Run(ctx, ClientConfig{
				HubURL: hubURL, Token: "t", Refresh: refresh,
				Hello: func() worker.Hello {
					h := quietHello()
					h.Agents = []worker.Agent{{ID: current.Load().(string), Installed: true, Available: true, IsDefault: true}}
					return h
				},
			})
		}()
		next := func() worker.Hello {
			t.Helper()
			select {
			case h := <-hellos:
				return h
			case <-time.After(5 * time.Second):
				t.Fatal("missing hello")
				return worker.Hello{}
			}
		}
		if got := next().Agents[0].ID; got != "opencode" {
			t.Fatalf("first = %q", got)
		}
		current.Store("claude-code")
		refresh <- struct{}{}
		if got := next().Agents[0].ID; got != "claude-code" {
			t.Fatalf("after refresh = %q", got)
		}
	})
}
