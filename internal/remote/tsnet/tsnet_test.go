package tsnet

import (
	"context"
	"errors"
	"net"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/remote"
)

func TestBuildServerAndValidateFlags(t *testing.T) {
	s := BuildServer(remote.Config{
		Hostname: "kin", StateDir: t.TempDir(), ControlURL: "https://headscale.example.com", Port: 7777,
	})
	if s.ControlURL() != "https://headscale.example.com" {
		t.Fatalf("ControlURL = %q", s.ControlURL())
	}
	if err := ValidateFlags(true, "https://example.com"); err == nil ||
		!strings.Contains(strings.ToLower(err.Error()), "funnel") || !strings.Contains(err.Error(), "control") {
		t.Fatalf("ValidateFlags(true, url) = %v", err)
	}
	if err := ValidateFlags(true, ""); err != nil {
		t.Fatal(err)
	}
	if err := ValidateFlags(false, "https://example.com"); err != nil {
		t.Fatal(err)
	}
}

func TestTransportListen(t *testing.T) {
	for _, tc := range []struct {
		name    string
		cfg     remote.Config
		upErr   error
		wantErr bool
	}{
		{"normal listen", remote.Config{Port: 7777, ControlURL: "https://hs.example"}, nil, false},
		{"funnel path", remote.Config{Funnel: true, Port: 7777}, nil, false},
		{"up error", remote.Config{Port: 7777}, errors.New("no network"), true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fake := &fakeServer{control: tc.cfg.ControlURL, url: "http://kin.tailnet.ts.net", upErr: tc.upErr}
			tr := &Transport{ServerFactory: func(cfg remote.Config) Server {
				if cfg.ControlURL != tc.cfg.ControlURL {
					t.Fatalf("ControlURL = %q", cfg.ControlURL)
				}
				return fake
			}}
			ln, err := tr.Listen(context.Background(), tc.cfg)
			if tc.wantErr {
				if err == nil {
					t.Fatal("expected error")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			defer ln.Close()
			if !fake.upCalled || (tc.cfg.Funnel && (!fake.funnelCalled || fake.funnelAddr != ":443")) || (!tc.cfg.Funnel && !fake.listenCalled) {
				t.Fatalf("unexpected server calls: %+v", fake)
			}
			if tr.Server().ControlURL() != tc.cfg.ControlURL {
				t.Fatal("server control URL not retained")
			}
		})
	}
}

type fakeServer struct {
	control, url, funnelAddr             string
	upErr                                error
	upCalled, listenCalled, funnelCalled bool
}

func (f *fakeServer) Up(context.Context) error { f.upCalled = true; return f.upErr }
func (f *fakeServer) Listen(string, string) (net.Listener, error) {
	f.listenCalled = true
	return &stubListener{}, nil
}
func (f *fakeServer) ListenFunnel(_ string, addr string) (net.Listener, error) {
	f.funnelCalled, f.funnelAddr = true, addr
	return &stubListener{}, nil
}
func (f *fakeServer) TailnetURL() string { return f.url }
func (f *fakeServer) FunnelURL() string  { return "" }
func (f *fakeServer) Close() error       { return nil }
func (f *fakeServer) ControlURL() string { return f.control }

type stubListener struct{}

func (s *stubListener) Accept() (net.Conn, error) { return nil, net.ErrClosed }
func (s *stubListener) Close() error              { return nil }
func (s *stubListener) Addr() net.Addr            { return &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 7777} }
