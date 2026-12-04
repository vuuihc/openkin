package server

import (
	"context"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/store"
)

func TestIdentityPairingAndRelayRuntime(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	first, err := ensureDesktopIdentity(ctx, st)
	if err != nil || first.ID == "" || first.Name == "" {
		t.Fatalf("first=%+v err=%v", first, err)
	}
	if second, err := ensureDesktopIdentity(ctx, st); err != nil || second != first {
		t.Fatalf("second=%+v err=%v", second, err)
	}

	pairURL, err := issuePairingURL(ctx, st, "https://relay.example.test/?room=room-1&key=relay-key&token=old", "relay", desktopIdentity{ID: "desktop_1234abcd", Name: "Work Mac"})
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(pairURL)
	q := u.Query()
	if q.Get("desktop_id") != "desktop_1234abcd" || q.Get("desktop_name") != "Work Mac" || q.Get("pairing") != "1" || q.Get("token") == "" || q.Get("token") == "old" {
		t.Fatalf("pairing URL=%s", pairURL)
	}

	rctx, cancel := context.WithCancel(ctx)
	defer cancel()
	rt := newRelayRuntime(rctx, t.TempDir(), "http://127.0.0.1:7777", st, func() string { return "master-token" }, desktopIdentity{ID: "desktop_1234abcd", Name: "Work Mac"})
	if _, err := rt.Configure(ctx, "ftp://relay.example"); err == nil {
		t.Fatal("accepted ftp relay URL")
	}
	status, err := rt.Configure(ctx, "wss://relay.example")
	if err != nil || status.State != "connecting" || status.URL != "wss://relay.example" || status.ConnectURL == "" || status.PairingURL == "" ||
		!strings.Contains(status.PairingURL, "desktop_id=desktop_1234abcd") || !strings.Contains(status.PairingURL, "desktop_name=Work+Mac") {
		t.Fatalf("status=%+v err=%v", status, err)
	}
	if refreshed, err := rt.RefreshPairing(ctx); err != nil || refreshed.PairingURL == status.PairingURL {
		t.Fatalf("refresh=%+v err=%v", refreshed, err)
	}
	rt.Stop()
	if got := rt.Snapshot(); got.State != "disabled" {
		t.Fatalf("after stop=%+v", got)
	}
}
