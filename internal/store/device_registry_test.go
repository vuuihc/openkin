package store

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

func helloAgent(id string) DeviceAgent {
	return DeviceAgent{DeviceID: "device-1", AgentID: id, Installed: true, Available: true}
}

func TestRecordDeviceHelloAndInventory(t *testing.T) {
	ctx := context.Background()

	t.Run("upsert device replace agents and keep detail", func(t *testing.T) {
		st := openTestStore(t)
		detail := DeviceAgent{
			DeviceID: "device-1", AgentID: "claude-code", Name: "Claude Code", Kind: "native",
			Family: "claude", Transport: "native", Installed: true, Available: false,
			Version: "2.0.1", Reason: "not signed in", DefaultModel: "opus", IsDefault: true,
			Models: []string{"opus", "sonnet"}, PermissionModes: []string{"default", "accept_edits"},
		}
		if err := st.RecordDeviceHello(ctx, "device-1", Device{
			Label: "studio", Platform: "darwin", Arch: "arm64",
			KinVersion: "1.2.3", Capabilities: `{"workspace_roots":["/code"],"max_concurrent":4}`,
		}, []DeviceAgent{detail, helloAgent("codex")}, 1000); err != nil {
			t.Fatal(err)
		}

		dev, err := st.GetDevice(ctx, "device-1")
		if err != nil || dev.Label != "studio" || dev.Platform != "darwin" || dev.Arch != "arm64" ||
			dev.Role != "node" || dev.Reachability != ReachabilityOnline || dev.LastSeenAt == nil || *dev.LastSeenAt != 1000 {
			t.Fatalf("device = %+v, err=%v", dev, err)
		}
		agents, err := st.ListDeviceAgents(ctx, "device-1")
		if err != nil || len(agents) != 2 {
			t.Fatalf("agents = %+v, err=%v", agents, err)
		}
		got := agents[0]
		if got.AgentID != "claude-code" || !got.Installed || got.Available || got.Version != "2.0.1" ||
			got.Reason != "not signed in" || got.DefaultModel != "opus" || !got.IsDefault ||
			got.Name != "Claude Code" || got.Kind != "native" || got.Family != "claude" || got.Transport != "native" ||
			!reflect.DeepEqual(got.Models, []string{"opus", "sonnet"}) ||
			!reflect.DeepEqual(got.PermissionModes, []string{"default", "accept_edits"}) {
			t.Fatalf("detail = %+v", got)
		}

		// Second hello replaces inventory and updates LastSeenAt.
		if err := st.RecordDeviceHello(ctx, "device-1", Device{Label: "studio", Platform: "darwin", Arch: "arm64"}, []DeviceAgent{helloAgent("codex")}, 2000); err != nil {
			t.Fatal(err)
		}
		if agents, err := st.ListDeviceAgents(ctx, "device-1"); err != nil || len(agents) != 1 || agents[0].AgentID != "codex" {
			t.Fatalf("agents after second hello = %+v, err=%v", agents, err)
		}
		if dev, err := st.GetDevice(ctx, "device-1"); err != nil || dev.LastSeenAt == nil || *dev.LastSeenAt != 2000 {
			t.Fatalf("device after second hello = %+v, err=%v", dev, err)
		}
	})

	t.Run("rejects bad input atomically", func(t *testing.T) {
		st := openTestStore(t)
		if err := st.RecordDeviceHello(ctx, "  ", Device{}, nil, 1000); err == nil {
			t.Fatal("empty device id accepted")
		}
		if err := st.RecordDeviceHello(ctx, "device-1", Device{Label: "studio"}, []DeviceAgent{helloAgent("claude-code"), {AgentID: "  "}}, 1000); err == nil {
			t.Fatal("blank agent id accepted")
		}
		if _, err := st.GetDevice(ctx, "device-1"); !errors.Is(err, ErrDeviceNotFound) {
			t.Fatalf("failed hello created device: %v", err)
		}
		if agents, err := st.ListDeviceAgents(ctx, "device-1"); err != nil || len(agents) != 0 {
			t.Fatalf("failed hello left agents: %+v, err=%v", agents, err)
		}
	})
}

func TestDevicePresenceListingAndRevocation(t *testing.T) {
	ctx := context.Background()

	t.Run("touch and reachability preserve inventory", func(t *testing.T) {
		st := openTestStore(t)
		if err := st.RecordDeviceHello(ctx, "device-1", Device{Label: "studio"}, []DeviceAgent{helloAgent("codex")}, 1000); err != nil {
			t.Fatal(err)
		}
		if err := st.SetDeviceReachability(ctx, "device-1", ReachabilityOffline); err != nil {
			t.Fatal(err)
		}
		if err := st.TouchDevice(ctx, "device-1", 5000); err != nil {
			t.Fatal(err)
		}
		if dev, err := st.GetDevice(ctx, "device-1"); err != nil || dev.Reachability != ReachabilityOnline || dev.LastSeenAt == nil || *dev.LastSeenAt != 5000 {
			t.Fatalf("after touch = %+v, err=%v", dev, err)
		}
		if agents, err := st.ListDeviceAgents(ctx, "device-1"); err != nil || len(agents) != 1 || agents[0].AgentID != "codex" {
			t.Fatalf("touch modified agents = %+v, err=%v", agents, err)
		}
		if err := st.SetDeviceReachability(ctx, "gone", ReachabilityOffline); err != nil {
			t.Fatal(err)
		}
		if err := st.TouchDevice(ctx, "gone", 6000); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("list paired fallback label and revocation", func(t *testing.T) {
		st := openTestStore(t)
		if err := st.InsertDeviceCredential(ctx, DeviceCredential{ID: "device-paired", TokenHash: "hash-1", Label: "phone", CreatedAt: 1000}); err != nil {
			t.Fatal(err)
		}
		if err := st.InsertDeviceCredential(ctx, DeviceCredential{ID: "device-node", TokenHash: "hash-2", Label: "spare", CreatedAt: 2000}); err != nil {
			t.Fatal(err)
		}
		if err := st.RecordDeviceHello(ctx, "device-node", Device{Label: "studio", Platform: "linux", Arch: "amd64"}, []DeviceAgent{helloAgent("codex")}, 3000); err != nil {
			t.Fatal(err)
		}

		devices, err := st.ListDevices(ctx)
		if err != nil || len(devices) != 2 ||
			devices[0].ID != "device-node" || devices[0].Label != "studio" || devices[0].Role != "node" || devices[0].Platform != "linux" ||
			devices[1].ID != "device-paired" || devices[1].Label != "phone" || devices[1].Reachability != ReachabilityUnknown || devices[1].LastSeenAt != nil {
			t.Fatalf("devices = %+v, err=%v", devices, err)
		}

		// Empty reported label falls back to pairing label.
		if err := st.RecordDeviceHello(ctx, "device-node", Device{Label: ""}, nil, 3500); err != nil {
			t.Fatal(err)
		}
		if devices, err := st.ListDevices(ctx); err != nil || devices[0].Label != "spare" {
			t.Fatalf("fallback label = %+v, err=%v", devices, err)
		}

		if err := st.RevokeDeviceCredential(ctx, "device-node", 4000); err != nil {
			t.Fatal(err)
		}
		if dev, err := st.GetDevice(ctx, "device-node"); err != nil || dev.RevokedAt == nil || *dev.RevokedAt != 4000 || dev.Reachability == ReachabilityOnline {
			t.Fatalf("revoked device = %+v, err=%v", dev, err)
		}
		if _, err := st.AuthenticateDevice(ctx, "hash-2", 5000); !errors.Is(err, ErrNotFound) {
			t.Fatalf("revoked auth err = %v, want ErrNotFound", err)
		}
	})
}
