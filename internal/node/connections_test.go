package node

import (
	"context"
	"errors"
	"testing"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func TestConnectionsLifecycleSendAndOnline(t *testing.T) {
	var ended []Sender
	conns := NewConnections(func(s Sender) { ended = append(ended, s) })

	if err := conns.Send(context.Background(), "missing", worker.Frame{}); !errors.Is(err, ErrOffline) {
		t.Fatalf("offline send = %v, want ErrOffline", err)
	}

	first, second := newTestConn("device-1"), newTestConn("device-1")
	if prev := conns.Attach(first); prev != nil {
		t.Fatalf("first prev = %v", prev)
	}
	if prev := conns.Attach(second); prev != first || len(ended) != 1 || ended[0] != Sender(first) {
		t.Fatalf("replace prev=%v ended=%v", prev, ended)
	}

	conns.Detach(first) // stale detach must not drop second or fire ended again
	if !conns.Connected("device-1") || len(ended) != 1 {
		t.Fatalf("stale detach corrupted state: connected=%v ended=%v", conns.Connected("device-1"), ended)
	}
	if err := conns.Send(context.Background(), "device-1", mustFrame(t, "turn.cancel", worker.TurnCancel{TurnID: "t1"})); err != nil {
		t.Fatal(err)
	}
	if len(second.sent()) != 1 || second.sent()[0].Kind != "turn.cancel" {
		t.Fatalf("sent = %v", second.sent())
	}

	conns.Attach(newTestConn("device-2"))
	if online := conns.Online(); len(online) != 2 {
		t.Fatalf("online = %v", online)
	}
	conns.Detach(second)
	if conns.Connected("device-1") || len(ended) != 2 || ended[1] != Sender(second) {
		t.Fatalf("detach live: connected=%v ended=%v", conns.Connected("device-1"), ended)
	}
}

func TestWSEndpointAndCapabilities(t *testing.T) {
	for _, tc := range []struct {
		in      string
		want    string
		wantErr bool
	}{
		{in: "https://kin.example.com", want: "wss://kin.example.com/api/node"},
		{in: "http://192.168.1.20:7777", want: "ws://192.168.1.20:7777/api/node"},
		{in: "https://kin.example.com/", want: "wss://kin.example.com/api/node"},
		{in: "wss://kin.example.com", want: "wss://kin.example.com/api/node"},
		{in: "", wantErr: true},
		{in: "kin.example.com", wantErr: true},
		{in: "ftp://kin.example.com", wantErr: true},
	} {
		got, err := wsEndpoint(tc.in)
		if (err != nil) != tc.wantErr || (!tc.wantErr && got != tc.want) {
			t.Errorf("wsEndpoint(%q) = (%q, %v), want (%q, err=%v)", tc.in, got, err, tc.want, tc.wantErr)
		}
	}

	if got := DecodeCapabilities(""); len(got.WorkspaceRoots) != 0 {
		t.Fatalf("empty capabilities = %v", got)
	}
	if got := DecodeCapabilities("{not json"); len(got.WorkspaceRoots) != 0 {
		t.Fatalf("junk capabilities = %v", got)
	}
	encoded, err := EncodeCapabilities(worker.Hello{
		WorkspaceRoots: []worker.WorkspaceRoot{{Path: "/code/a"}},
		MaxConcurrent:  3,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := DecodeCapabilities(encoded); len(got.WorkspaceRoots) != 1 || got.WorkspaceRoots[0].Path != "/code/a" || got.MaxConcurrent != 3 {
		t.Fatalf("round trip = %+v", got)
	}
}
