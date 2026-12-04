package server

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/vuuihc/openkin/internal/a2a"
	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/adapter/detect"
	"github.com/vuuihc/openkin/internal/agent"
	"github.com/vuuihc/openkin/internal/api"
	"github.com/vuuihc/openkin/internal/apns"
	authsvc "github.com/vuuihc/openkin/internal/auth"
	"github.com/vuuihc/openkin/internal/cloudflare"
	"github.com/vuuihc/openkin/internal/connectors"
	"github.com/vuuihc/openkin/internal/daemonlock"
	"github.com/vuuihc/openkin/internal/github"
	"github.com/vuuihc/openkin/internal/hub/workers"
	"github.com/vuuihc/openkin/internal/mcp"
	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/notify"
	"github.com/vuuihc/openkin/internal/provider"
	"github.com/vuuihc/openkin/internal/remote"
	remotetsnet "github.com/vuuihc/openkin/internal/remote/tsnet"
	"github.com/vuuihc/openkin/internal/routines"
	"github.com/vuuihc/openkin/internal/secret"
	"github.com/vuuihc/openkin/internal/skills"
	"github.com/vuuihc/openkin/internal/sleepguard"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
	"github.com/vuuihc/openkin/internal/terminal"
	"github.com/vuuihc/openkin/internal/workspace"
	"github.com/vuuihc/openkin/web"
)

const defaultPort = 7777

// stringList collects a flag given more than once, and also splits commas, so
// `--root a --root b` and `--root a,b` mean the same thing.
type stringList []string

func (l *stringList) String() string { return strings.Join(*l, ",") }

func (l *stringList) Set(value string) error {
	for _, item := range strings.Split(value, ",") {
		if item = strings.TrimSpace(item); item != "" {
			*l = append(*l, item)
		}
	}
	return nil
}

// Roles a Kin process can take.
const (
	RoleStandalone = "standalone"
	RoleHub        = "hub"
)

// ServeFlags are CLI options for `kin serve` (spec §7).
type ServeFlags struct {
	Port         int
	LAN          bool
	Tailscale    bool
	Funnel       bool
	TSControlURL string
	RelayURL     string // WebSocket relay URL (e.g. wss://kin-relay.example.com)
	Role         string // standalone (default) or hub
	Domain       string // public hostname; required for --role hub
	ACMEEmail    string // Let's Encrypt contact address; optional
	// BehindProxy puts the Hub on its plain --port behind an operator's reverse proxy/tunnel, which terminates TLS.
	BehindProxy bool
	// HubURL makes this daemon a Node: it keeps serving this machine and also runs turns the named Hub dispatches here.
	HubURL string
	// NodeToken is the device credential `kin hub node-token` printed.
	NodeToken string
	// NodeRoots are extra directories this machine will run dispatched work in, on top of the projects it already has.
	NodeRoots []string
	// CheckoutRoot is where this machine keeps the repositories it fetches for a console that cannot reach them itself.
	CheckoutRoot string
	// AllowYOLO lets a dispatched turn run with the agent's permission system switched off.
	AllowYOLO bool
	Args      []string // remaining args after command name
}

// ParseServeFlags parses flags from args (typically os.Args[2:]).
func ParseServeFlags(args []string) (ServeFlags, error) {
	var f ServeFlags
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.IntVar(&f.Port, "port", defaultPort, "HTTP listen port")
	fs.BoolVar(&f.LAN, "lan", false, "bind 0.0.0.0 and print LAN QR")
	fs.BoolVar(&f.Tailscale, "tailscale", false, "also serve via tsnet node \"kin\"")
	fs.BoolVar(&f.Funnel, "funnel", false, "public HTTPS via Tailscale Funnel (requires --tailscale)")
	fs.StringVar(&f.TSControlURL, "ts-control-url", "", "Headscale/custom control URL for tsnet")
	fs.StringVar(&f.RelayURL, "relay", "", "WebSocket relay URL (e.g. wss://kin-relay.example.com)")
	fs.StringVar(&f.Role, "role", RoleStandalone, "process role: standalone or hub")
	fs.StringVar(&f.Domain, "domain", "", "public hostname for --role hub (e.g. kin.example.com)")
	fs.StringVar(&f.ACMEEmail, "acme-email", "", "Let's Encrypt contact address for --role hub")
	fs.BoolVar(&f.BehindProxy, "behind-proxy", false,
		"--role hub: serve on --port behind an operator-configured reverse proxy instead of terminating TLS")
	fs.StringVar(&f.HubURL, "hub", "", "run turns for this Hub (makes this machine a Node)")
	fs.StringVar(&f.NodeToken, "token", "", "device token for --hub; defaults to ~/.kin/node-token")
	var roots stringList
	fs.Var(&roots, "root", "an extra directory to run dispatched work in (repeatable, comma-separated)")
	fs.StringVar(&f.CheckoutRoot, "checkout-root", "",
		"where to keep repositories fetched for a remote console (default <state dir>/checkouts, \"off\" to fetch none)")
	fs.BoolVar(&f.AllowYOLO, "allow-yolo", false, "let turns dispatched from --hub run with agent permissions bypassed")
	if err := fs.Parse(args); err != nil {
		return f, err
	}
	f.Args = fs.Args()
	f.NodeRoots = roots

	f.Role = strings.ToLower(strings.TrimSpace(f.Role))
	if f.Role == "" {
		f.Role = RoleStandalone
	}
	switch f.Role {
	case RoleStandalone, RoleHub:
	default:
		return f, fmt.Errorf("unknown --role %q (want %s or %s; a machine that works for a Hub keeps --role standalone and adds --hub)",
			f.Role, RoleStandalone, RoleHub)
	}
	if f.Role == RoleHub && strings.TrimSpace(f.Domain) == "" {
		return f, fmt.Errorf("--role hub requires --domain")
	}
	if f.Role == RoleStandalone && strings.TrimSpace(f.Domain) != "" {
		return f, fmt.Errorf("--domain requires --role hub")
	}
	if f.Funnel && !f.Tailscale {
		return f, fmt.Errorf("--funnel requires --tailscale")
	}
	if err := remotetsnet.ValidateFlags(f.Funnel, f.TSControlURL); err != nil {
		return f, err
	}
	if f.Role == RoleHub && strings.TrimSpace(f.HubURL) != "" {
		return f, fmt.Errorf("--hub cannot be combined with --role hub: a Hub does not work for another Hub")
	}
	if f.Port <= 0 {
		f.Port = defaultPort
	}
	return f, nil
}

func warnToStderr(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "kin: warning: "+format+"\n", args...)
}

// Serve starts the HTTP daemon on the configured transports (spec §7).
func Serve(version string) error {
	flags, err := ParseServeFlags(os.Args[2:])
	if err != nil {
		return err
	}
	return ServeWith(version, flags)
}

// ServeWith starts the daemon with explicit flags (tests / main).
func ServeWith(version string, flags ServeFlags) error {
	timestampStderr()
	startup := startupTraceFromEnv(os.Stderr, time.Now)
	// Closes the pre-ServeWith edge: when the launcher exported its spawn
	// instant, this line reports exec, dyld and runtime init as one segment.
	startup.mark("process")

	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(stateDir, "logs"), 0o700); err != nil {
		return fmt.Errorf("state dir: %w", err)
	}
	startup.mark("state-dir")

	lock, err := daemonlock.Acquire(stateDir)
	if err != nil {
		return err
	}
	defer lock.Close()
	startup.mark("lock")

	token, err := remote.EnsureToken(stateDir)
	if err != nil {
		return err
	}
	tokenPath := remote.TokenFile(stateDir)

	// Port override for parallel local runs / tests (M1).
	port := flags.Port
	if p := os.Getenv("KIN_PORT"); p != "" {
		var n int
		if _, err := fmt.Sscanf(p, "%d", &n); err == nil && n > 0 {
			port = n
		}
	}

	st, err := store.Open(filepath.Join(stateDir, "kin.db"))
	if err != nil {
		return err
	}
	defer st.Close()
	startup.mark("store-open")
	secretStore, err := secret.NewDefaultStore(filepath.Join(stateDir, "secrets"))
	if err != nil {
		return err
	}
	provider.SetSecretStore(secretStore)
	taskBus := task.NewBus()
	connectorManager := connectors.NewManager(secretStore, connectors.StoreAuditSink{
		Store:     st,
		Publisher: taskBus,
	})
	githubService := github.NewService(st)

	// Persist control URL setting when provided.
	ctx := context.Background()
	identity, err := ensureDesktopIdentity(ctx, st)
	if err != nil {
		return err
	}
	if err := st.RegisterLocalDevice(ctx, store.Device{
		ID:         identity.ID,
		Label:      identity.Name,
		Platform:   runtime.GOOS,
		Arch:       runtime.GOARCH,
		Role:       "hub",
		KinVersion: version,
	}, time.Now().UnixMilli()); err != nil {
		return err
	}
	startup.mark("device")
	if err := st.AdoptUnownedAgentSessions(ctx, identity.ID); err != nil {
		return err
	}
	startup.mark("adopt")
	if flags.TSControlURL != "" {
		_ = st.SetSetting(ctx, "tailscale.control_url", flags.TSControlURL)
	} else if v, err := st.GetSetting(ctx, "tailscale.control_url"); err == nil && v != "" && flags.Tailscale {
		flags.TSControlURL = v
		// Re-validate funnel + stored control URL.
		if err := remotetsnet.ValidateFlags(flags.Funnel, flags.TSControlURL); err != nil {
			return err
		}
	}

	// Build pluggable agent registry (composition root).
	daemonURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	tokenFn := func() string {
		b, err := os.ReadFile(filepath.Join(stateDir, "token"))
		if err != nil {
			return token
		}
		return strings.TrimSpace(string(b))
	}
	relayCtx, relayCancel := context.WithCancel(context.Background())
	defer relayCancel()
	relayRuntime := newRelayRuntime(
		relayCtx,
		stateDir,
		daemonURL,
		st,
		tokenFn,
		identity,
	)
	defer relayRuntime.Stop()
	fallbackBaseURL := daemonURL
	reg, err := buildAgentRegistry(ctx, daemonURL, tokenFn, version)
	if err != nil {
		return err
	}
	startup.mark("agents")
	for _, id := range reg.IDs() {
		registration, ok := reg.Get(id)
		if !ok {
			continue
		}
		status := registration.Status(ctx)
		if status.Available {
			if status.Binary != "" {
				fmt.Printf("agent %s: %s\n", id, status.Binary)
			} else {
				fmt.Printf("agent %s: ready\n", id)
			}
		} else {
			reason := status.Reason
			if reason == "" {
				reason = "unavailable"
			}
			fmt.Printf("agent %s: %s\n", id, reason)
		}
	}
	startup.mark("engine-catalog")

	maxConcurrent := task.DefaultMaxConcurrent
	if v, err := st.GetSetting(ctx, "task.max_concurrent"); err == nil {
		if n, perr := strconv.Atoi(strings.TrimSpace(v)); perr == nil && n > 0 {
			maxConcurrent = n
		}
	}
	wsMgr := workspace.NewManager(stateDir)
	defaultPreference := func(c context.Context) (string, error) {
		pref, err := st.GetSetting(c, "agent.default")
		return strings.TrimSpace(pref), err
	}
	startup.mark("engine-workspace")
	apnsClient, apnsErr := apns.FromSettings(ctx, st)
	if apnsErr != nil && !errors.Is(apnsErr, apns.ErrNotConfigured) {
		fmt.Fprintf(os.Stderr, "kin: apns: %v\n", apnsErr)
	}
	var apnsSender api.APNsSender
	if apnsClient != nil {
		apnsSender = apnsClient
	}
	startup.mark("engine-notifier")
	loadAPNs := func(ctx context.Context) (*apns.Client, error) {
		client, err := apns.FromSettings(ctx, st)
		if errors.Is(err, apns.ErrNotConfigured) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return client, nil
	}
	var routineNotifyForwarder *node.RoutineNotifyForwarder
	if strings.TrimSpace(flags.HubURL) != "" {
		routineNotifyForwarder = node.NewRoutineNotifyForwarder(warnToStderr)
		defer routineNotifyForwarder.Close()
	}

	var routineForward func(ctx context.Context, event notify.RoutineEvent)
	if routineNotifyForwarder != nil {
		routineForward = func(ctx context.Context, event notify.RoutineEvent) {
			_ = routineNotifyForwarder.Send(ctx, event)
		}
	}

	notifier := &notify.Sender{
		Store:   st,
		Devices: st,
		APNs:    apnsSender,
		APNsFor: func(ctx context.Context) (notify.APNsSender, error) {
			client, err := loadAPNs(ctx)
			if client == nil {
				return nil, err
			}
			return client, nil
		},
		Events:         busNotifier{bus: taskBus, ownerOf: st.TaskOwner},
		SessionLive:    st.AuthSessionLive,
		OwnerOf:        st.TaskOwner,
		OwnerAccount:   st.OwnerAccountID,
		RoutineForward: routineForward,
	}
	workerRegistry := workers.NewRegistry(workers.DefaultLeaseTTL, func(record workers.Record) {
		notifier.NotifyWorkerOffline(context.Background(), record.WorkerID, "", record.Label)
	})
	var nodeTurns *node.Turns
	var nodeApprovals *node.Approvals
	var nodeQueries *node.Queries
	nodeConns := node.NewConnections(func(ended node.Sender) {
		if nodeQueries != nil {
			for _, queryID := range nodeQueries.Abandon(ended) {
				fmt.Fprintf(os.Stderr, "kin: warning: question %s ended with its device connection\n", queryID)
			}
		}
		if nodeApprovals != nil {
			for _, approvalID := range nodeApprovals.Abandon(ended) {
				fmt.Fprintf(os.Stderr, "kin: warning: approval %s settled when its device disconnected\n", approvalID)
			}
		}
		if nodeTurns != nil {
			for _, turnID := range nodeTurns.Abandon(ended) {
				fmt.Fprintf(os.Stderr, "kin: warning: turn %s is waiting for its device to reconnect\n", turnID)
			}
		}
	})
	// Session titles: truncate immediately, then replace via cognition provider when configured.
	titleResolver := func(c context.Context) (provider.Client, provider.Config, error) {
		cfg, err := provider.LoadConfig(c, st)
		if err != nil {
			return nil, cfg, err
		}
		if !cfg.Configured() {
			return nil, cfg, fmt.Errorf("provider not configured")
		}
		cli, err := provider.NewClient(cfg)
		return cli, cfg, err
	}
	skillManager := skills.NewManager(skills.Config{
		BundledDir: filepath.Join(stateDir, "bundled-skills"),
		UserDir:    filepath.Join(stateDir, "skills"),
	})
	providerEntryResolver := func(ctx context.Context, providerID string) (adapter.ProviderConfig, error) {
		providerRegistry, err := provider.LoadRegistry(ctx, st)
		if err != nil {
			return adapter.ProviderConfig{}, err
		}
		entry, ok := providerRegistry.ByID(providerID)
		if !ok {
			return adapter.ProviderConfig{}, fmt.Errorf("provider %q not found", providerID)
		}
		cfg := entry.Config()
		return adapter.ProviderConfig{
			Kind:    cfg.Kind,
			BaseURL: cfg.BaseURL,
			APIKey:  cfg.APIKey,
			Model:   cfg.Model,
		}, nil
	}
	eng, err := task.NewConfiguredEngine(task.EngineConfig{
		Store:                 st,
		Agents:                reg,
		Bus:                   taskBus,
		MaxConcurrent:         maxConcurrent,
		Workspace:             wsMgr,
		DefaultPreference:     defaultPreference,
		Notifier:              notifier,
		TitleResolver:         titleResolver,
		ProviderEntryResolver: providerEntryResolver,
		Skills:                skillManager,
		ExpiryInterval:        time.Minute,
	})
	if err != nil {
		return err
	}
	startup.mark("engine-configure")
	startup.mark("engine-build")
	defer eng.Close()
	if err := eng.Start(context.Background()); err != nil {
		return err
	}
	startup.mark("engine-start")
	sleepGuard := sleepguard.New()
	guardCtx, guardCancel := context.WithCancel(context.Background())
	defer guardCancel()
	defer sleepGuard.Close()
	go runSleepGuard(guardCtx, sleepGuard, taskBus, func(ctx context.Context) (bool, error) {
		return st.HasActiveTasks(ctx)
	})
	static, err := uiHandler()
	if err != nil {
		return err
	}

	auth := remote.NewFileAuth(tokenPath)
	mode := networkMode(flags)

	var hub *remote.Hub
	var accounts *authsvc.Service
	var oidcProvider *authsvc.OIDCProvider
	if flags.Role == RoleHub {
		if !flags.BehindProxy {
			hub, err = remote.NewHub(remote.HubConfig{
				Domain:   flags.Domain,
				Email:    flags.ACMEEmail,
				StateDir: stateDir,
			})
			if err != nil {
				return err
			}
			defer func() { _ = hub.Close() }()
			startup.mark("hub")
		}

		accounts = authsvc.New(st, authsvc.Config{
			OnMergedByEmail: func(userID, provider, label string) {
				title := "New sign-in linked to your account"
				body := provider + " was linked by email verification. You can remove it in Settings."
				if label != "" {
					body = provider + " (" + label + ") was linked by email verification. You can remove it in Settings."
				}
				notifier.Send(context.Background(), notify.Payload{
					Title:       title,
					Body:        body,
					Kind:        "account",
					ID:          "merge-" + provider + "-" + userID,
					OwnerUserID: userID,
				})
			},
		})
		oidcProvider, err = buildOIDCProvider(context.Background(), hub)
		if err != nil {
			return err
		}
	}
	terminals := newTerminalManager(terminal.DetectProfiles)
	defer terminals.Close()
	nodeTurns = node.NewTurns()
	nodeTurns.ReconnectGrace = nodeReconnectGrace()
	nodeTurns.Warn = warnToStderr
	nodeApprovals = &node.Approvals{
		Turns:  nodeTurns,
		Engine: eng,
		Warn:   warnToStderr,
	}
	uploadsDir := filepath.Join(stateDir, "uploads")
	eng.SetRemoteRunner(identity.ID, func(t store.Task, executionID string) (adapter.Adapter, error) {
		return &node.Adapter{
			Conns: nodeConns, Turns: nodeTurns,
			DeviceID:    t.ExecutingDeviceID,
			DeviceLabel: deviceLabel(st, t.ExecutingDeviceID),
			UploadsDir:  uploadsDir,
		}, nil
	})

	routineScheduler := &routines.Scheduler{
		Store:            st,
		Engine:           eng,
		DeviceID:         identity.ID,
		TotalConcurrency: maxConcurrent,
		ValidateCreate: func(c context.Context, req task.CreateRequest) error {
			if err := api.ValidateTaskCreateRequest(c, req); err != nil {
				return err
			}
			return api.ValidateExecutingDevice(c, st, identity.ID, req.ExecutingDeviceID)
		},
		OnCreateFailed: st.DeleteMCPTaskOrigin,
	}
	serveCtx, stopServe := context.WithCancel(context.Background())
	defer stopServe()
	routineScheduler.StartLoop(serveCtx, routines.DefaultTickInterval)

	checkoutRoot, machineRoots, err := workRoots(ctx, st, stateDir, flags)
	if err != nil {
		return err
	}
	nodeQueries = node.NewQueries()

	srvAPI := &api.Server{
		Store:             st,
		Auth:              auth,
		Accounts:          accounts,
		OIDC:              oidcProvider,
		Engine:            eng,
		Agents:            reg,
		Connectors:        connectorManager,
		GitHub:            githubService,
		TrustProxyHeaders: flags.BehindProxy,
		RunRoutine: func(c context.Context, id string) (store.Task, error) {
			return routineScheduler.RunNow(c, id)
		},
		MCP: &mcp.Server{
			Store:        st,
			Engine:       eng,
			ArtifactsDir: filepath.Join(stateDir, "artifacts"),
			Version:      version,
			ValidateCreate: func(c context.Context, req *task.CreateRequest) error {
				if req == nil {
					return fmt.Errorf("create request is required")
				}
				if req.Agent == "" {
					req.Agent = eng.DefaultAgentContext(c)
				}
				if err := api.ValidateTaskCreateRequest(c, *req); err != nil {
					return err
				}
				return api.ValidateExecutingDevice(c, st, identity.ID, req.ExecutingDeviceID)
			},
			ValidateFollowUp: func(c context.Context, id string, req *task.FollowUpRequest) error {
				return api.ValidateTaskFollowUpRequest(c, eng, id, req)
			},
			RunRoutine: func(c context.Context, id string, origin store.MCPTaskOrigin) (any, error) {
				return routineScheduler.RunNowWithOrigin(c, id, func(reserved store.Task) error {
					origin.TaskID = reserved.ID
					origin.CreatedAt = reserved.CreatedAt
					return st.RecordMCPTaskOrigin(c, origin)
				})
			},
			PrepareCreate: func(c context.Context, req *task.CreateRequest) {
				api.PrepareTaskCreate(c, st, filepath.Join(stateDir, "projects"), req)
			},
		},
		Workspace:    wsMgr,
		Terminals:    terminals,
		Version:      version,
		DesktopID:    identity.ID,
		DesktopName:  identity.Name,
		Static:       static,
		UploadsDir:   uploadsDir,
		ArtifactsDir: filepath.Join(stateDir, "artifacts"),
		ProjectsDir:  filepath.Join(stateDir, "projects"),
		Workers:      workerRegistry,
		Nodes:        nodeConns,
		Queries:      nodeQueries,
		APNs:         apnsSender,
		APNsFor: func(ctx context.Context) (api.APNsSender, error) {
			client, err := loadAPNs(ctx)
			if client == nil {
				return nil, err
			}
			return client, nil
		},
		Notify: notifier,
		LocalMachine: &node.Responder{
			Roots: machineRoots, CheckoutRoot: checkoutRoot, Workspace: wsMgr,
			Sessions: reg, Warn: warnToStderr,
			Routines: node.LocalRoutineCaller(daemonURL, tokenFn),
			Tasks:    node.LocalTaskReader(daemonURL, tokenFn),
		},
		NodeFrames: node.RouteFrame(nodeTurns, nodeApprovals, nodeQueries),
		A2A:        &a2a.Server{Store: st, Engine: eng, Version: version, Enabled: strings.EqualFold(os.Getenv("KIN_A2A_ENABLED"), "1")},
		ProviderResolve: func(c context.Context) (provider.Client, provider.Config, error) {
			cfg, err := provider.LoadConfig(c, st)
			if err != nil {
				return nil, cfg, err
			}
			if !cfg.Configured() {
				return nil, cfg, fmt.Errorf("provider not configured")
			}
			cli, err := provider.NewClient(cfg)
			return cli, cfg, err
		},
		RelaySnapshot:       relayRuntime.Snapshot,
		RefreshRelayPairing: relayRuntime.RefreshPairing,
		NetworkMode:         mode,
		ListAgents: func() []api.AgentInfo {
			pref, _ := st.GetSetting(context.Background(), "agent.default")
			list := reg.List(context.Background(), strings.TrimSpace(pref))
			out := make([]api.AgentInfo, 0, len(list))
			seen := make(map[string]bool, len(list))
			for _, i := range list {
				caps := make([]string, 0, len(i.Capabilities))
				for _, c := range i.Capabilities {
					caps = append(caps, string(c))
				}
				if _, hasCatalog := reg.SessionCatalog(i.ID); !hasCatalog {
					filtered := caps[:0]
					for _, capability := range caps {
						if strings.HasPrefix(capability, "session_") {
							continue
						}
						filtered = append(filtered, capability)
					}
					caps = filtered
				}
				models := make([]api.AgentModelOption, len(i.Models))
				for j, model := range i.Models {
					models[j] = api.AgentModelOption{
						ID:    model.ID,
						Label: model.Label,
						Tier:  model.Tier,
					}
				}
				out = append(out, api.AgentInfo{
					ID:              i.ID,
					Name:            i.Name,
					Kind:            string(i.Kind),
					Capabilities:    caps,
					Binary:          i.Binary,
					Installed:       i.Installed,
					Available:       i.Available,
					Reason:          i.Reason,
					Default:         i.Default,
					InstallURL:      detect.InstallURL(i.ID),
					Models:          models,
					ModelListSource: i.ModelSource,
					ModelListStatus: i.ModelStatus,
					PermissionModes: agentPermissionModes(reg, i.ID),
				})
				seen[i.ID] = true
			}
			// Merge full skills discovery catalog so the UI can show
			// presence-only / not-installed agents with install CTAs.
			for _, p := range detect.ScanPresence(strings.TrimSpace(pref)) {
				if seen[p.ID] {
					continue
				}
				reason := p.Reason
				if reason == "" {
					if p.Installed {
						reason = "installed; no known headless CLI mode"
					} else {
						reason = "not installed"
					}
				}
				out = append(out, api.AgentInfo{
					ID:              p.ID,
					Name:            p.Name,
					Kind:            "cli",
					Binary:          p.Binary,
					Installed:       p.Installed,
					Available:       false, // presence-only / Tier 3
					Reason:          reason,
					InstallURL:      detect.InstallURL(p.ID),
					ModelListSource: "none",
					ModelListStatus: "unavailable",
				})
				seen[p.ID] = true
			}
			return out
		},
		ListAgentProviders: func() []agent.ProviderInfo {
			return listAgentProviders(reg)
		},
		Cloudflare: &cloudflare.Service{
			Store:       st,
			Secrets:     secretStore,
			RedirectURI: daemonURL + "/api/cloudflare/oauth/callback",
		},
	}
	srvAPI.BindGitHubMachines()
	srvAPI.ConfigureRelay = func(c context.Context, rawURL string) (api.RelayStatus, error) {
		status, err := relayRuntime.Configure(c, rawURL)
		if err != nil {
			return status, err
		}
		baseURL := daemonURL
		if status.URL != "" {
			baseURL = relayRuntime.BaseURL()
		} else {
			baseURL = fallbackBaseURL
		}
		if err := st.SetSetting(c, notify.KeyBaseURL, baseURL); err != nil {
			return status, fmt.Errorf("persist relay base URL: %w", err)
		}
		srvAPI.BaseURL = baseURL
		return status, nil
	}

	if _, err := buildFederationProxy(hub, srvAPI); err != nil {
		return err
	}

	handler := srvAPI.Handler()

	// Build transports.
	cfg := remote.Config{Port: port}
	var transports []remote.Transport
	if flags.LAN {
		transports = append(transports, remote.LAN{})
	} else {
		transports = append(transports, remote.Loopback{})
	}
	if hub != nil {
		if !flags.BehindProxy {
			transports = append(transports, hub)
		}
	}

	var tsTransport *remotetsnet.Transport
	if flags.Tailscale {
		tsDir := filepath.Join(stateDir, "tsnet")
		tsTransport = &remotetsnet.Transport{
			OnReady: func(base string) {
				fmt.Printf("tsnet ready: %s\n", base)
			},
		}
		_ = tsDir // used in cfg below
		transports = append(transports, tsTransport)
	}

	listenCtx, listenCancel := context.WithCancel(serveCtx)
	defer listenCancel()
	go runWorkerLeaseSweep(listenCtx, workerRegistry)
	go runPRReconcile(listenCtx, githubService)
	go runSessionPrune(listenCtx, accounts)

	var listeners []listenerInfo

	for _, tr := range transports {
		tcfg := cfg
		if tr.Name() == "tsnet" {
			tcfg.Hostname = "kin"
			tcfg.StateDir = filepath.Join(stateDir, "tsnet")
			tcfg.ControlURL = flags.TSControlURL
			tcfg.Funnel = flags.Funnel
		}
		ln, err := tr.Listen(listenCtx, tcfg)
		if err != nil {
			// Close any already-open listeners.
			for _, a := range listeners {
				if a.ln != nil {
					_ = a.ln.Close()
				}
			}
			return fmt.Errorf("%s: %w", tr.Name(), err)
		}
		a := listenerInfo{name: tr.Name(), ln: ln}
		switch tr.Name() {
		case "hub":
			a.tls = true
			a.url = hub.URL()
		case "loopback":
			a.url = fmt.Sprintf("http://127.0.0.1:%d", port)
			a.open = a.url + "/?token=" + auth.Token()
			a.qr = a.url + "/?token=" + auth.Token()
		case "lan":
			ip := remote.PrimaryLANIP()
			a.url = fmt.Sprintf("http://%s:%d", ip, port)
			a.open = a.url + "/?token=" + auth.Token()
			a.qr = a.url + "/?token=" + auth.Token()
		case "tsnet":
			if tsTransport != nil && tsTransport.Server() != nil {
				s := tsTransport.Server()
				if flags.Funnel {
					if u := s.FunnelURL(); u != "" {
						a.url = u
					} else if u := s.TailnetURL(); u != "" {
						// Funnel URL may appear after certs; fall back to tailnet HTTPS guess.
						a.url = strings.Replace(u, "http://", "https://", 1)
					}
				} else if u := s.TailnetURL(); u != "" {
					a.url = u
					// Append port if not default and URL is hostname-based without port.
					if port != 80 && port != 443 && !strings.Contains(u, ":"+fmt.Sprint(port)) {
						a.url = fmt.Sprintf("%s:%d", u, port)
					}
				}
			}
			if a.url == "" {
				a.url = fmt.Sprintf("http://kin:%d", port)
			}
			a.open = a.url + "/?token=" + auth.Token()

			a.qr = a.url + "/?token=" + auth.Token()
		}
		a.qr, err = issuePairingURL(ctx, st, a.qr, tr.Name(), identity)
		if err != nil {
			return err
		}
		listeners = append(listeners, a)
	}
	startup.mark("listen")

	initialRelayURL := strings.TrimSpace(flags.RelayURL)
	if initialRelayURL == "" {
		initialRelayURL, _ = st.GetSetting(ctx, "relay.url")
	}
	if directURL := mostPublicURL(listeners); directURL != "" {
		fallbackBaseURL = directURL
	}
	if initialRelayURL != "" {
		relayStatus, relayErr := srvAPI.ConfigureRelay(ctx, initialRelayURL)
		if relayErr != nil {
			return relayErr
		}
		listeners = append(listeners, listenerInfo{
			name: "relay",
			url:  relayRuntime.BaseURL(),
			open: relayStatus.OpenURL,
			qr:   relayStatus.PairingURL,
		})
	}

	// ui.base_url = most-public active listener (funnel > tsnet > relay > lan > loopback).
	baseURL := mostPublicURL(listeners)
	if baseURL != "" {
		_ = st.SetSetting(ctx, notify.KeyBaseURL, baseURL)
		srvAPI.BaseURL = baseURL
	}
	// Connection URL for Settings QR (with token).
	if qr := mostPublicQR(listeners); qr != "" {
		srvAPI.ConnectURL = qr
	}
	srvAPI.Token = auth.Token()
	// Token re-read for settings API.
	srvAPI.TokenFn = auth.Token

	// Print status + QR.
	fmt.Printf("kin listening (%s)\n", mode)
	for _, a := range listeners {
		if a.ln != nil {
			fmt.Printf("  [%s] %s\n", a.name, a.ln.Addr())
		} else {
			fmt.Printf("  [%s]\n", a.name)
		}
		if a.url != "" {
			fmt.Printf("       %s\n", a.url)
		}
		if a.open != "" {
			fmt.Printf("       web: %s\n", a.open)
		}
	}
	fmt.Printf("  token file: %s\n", tokenPath)
	if checkoutRoot != "" {
		fmt.Printf("  checkout root: %s (--checkout-root off fetches nothing)\n", checkoutRoot)
	}

	if accounts != nil {
		printBootstrapState(context.Background(), accounts, flags.Domain)
	}

	// Print the browser link and the one-time pairing link separately.
	if openURL := mostPublicOpen(listeners); openURL != "" {
		fmt.Printf("  open: %s\n", openURL)
	}
	qrURL := mostPublicQR(listeners)
	if qrURL != "" {
		fmt.Printf("  pair: %s\n", qrURL)
		if flags.LAN || flags.Tailscale {
			fmt.Println()
			if err := remote.PrintQR(os.Stdout, qrURL); err != nil {
				fmt.Fprintf(os.Stderr, "warning: qr: %v\n", err)
			}
		}
	}

	nodeCtx, stopNode := context.WithCancel(context.Background())
	defer stopNode()
	if strings.TrimSpace(flags.HubURL) != "" {
		executor := &node.Executor{
			Runners:   agentRunners{reg: reg},
			AllowYOLO: flags.AllowYOLO,
			Warn:      warnToStderr,
			// The same list the console reads and the Hub is told about: what this
			// machine offers to work in is what it will accept work in.
			Roots: machineRoots,
		}
		defer executor.Stop()
		approvalRelay := &node.ApprovalRelay{
			Executor: executor,
			Warn:     warnToStderr,
		}
		srvAPI.ApprovalRelay = approvalRelay
		nodeRefresh := make(chan struct{}, 1)
		srvAPI.RefreshNodeHello = func() {
			select {
			case nodeRefresh <- struct{}{}:
			default:
			}
		}
		go func() {
			err := runNode(nodeCtx, version, flags, st, reg, executor, approvalRelay, srvAPI.LocalMachine, nodeRefresh, routineNotifyForwarder)
			// A canceled context is this daemon shutting down, not a failure.
			if err != nil && nodeCtx.Err() == nil {
				fmt.Fprintf(os.Stderr, "kin: node: %v\n", err)
			}
		}()
	}

	// Serve all listeners. TLSConfig must be set before any Serve call, so it
	// is assigned here rather than inside the loop.
	httpServer := &http.Server{Handler: handler}
	// --behind-proxy leaves hub nil on purpose: the proxy owns TLS and the
	// challenge port, so neither is configured here.
	if hub != nil {
		httpServer.TLSConfig = hub.TLSConfig()
		if err := hub.StartChallengeServer(); err != nil {
			fmt.Fprintf(os.Stderr, "kin: warning: %v\n", err)
			fmt.Fprintln(os.Stderr, "kin: warning: certificate renewal will fail until port 80 is reachable")
		}
	}
	errCh := make(chan error, len(listeners))
	var wg sync.WaitGroup
	for _, a := range listeners {
		if a.ln == nil {
			continue
		}
		wg.Add(1)
		go func(a listenerInfo) {
			defer wg.Done()
			var err error
			if a.tls {
				err = httpServer.ServeTLS(a.ln, "", "")
			} else {
				err = httpServer.Serve(a.ln)
			}
			if err != nil && !errors.Is(err, http.ErrServerClosed) {
				errCh <- err
			}
		}(a)
	}
	startup.mark("ready")

	// Graceful shutdown on SIGINT/SIGTERM.
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		fmt.Printf("\nkin: got %v, shutting down\n", sig)
	case err := <-errCh:
		listenCancel()
		_ = httpServer.Close()
		for _, a := range listeners {
			if a.ln != nil {
				_ = a.ln.Close()
			}
		}
		return err
	}

	listenCancel()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutdownCtx)
	for _, a := range listeners {
		if a.ln != nil {
			_ = a.ln.Close()
		}
	}
	wg.Wait()
	return nil
}

func runSleepGuard(
	ctx context.Context,
	guard *sleepguard.Guard,
	bus *task.Bus,
	hasActive func(context.Context) (bool, error),
) {
	for {
		if bus == nil {
			_ = guard.Close()
			return
		}
		sub := bus.Subscribe()
		active := false
		if hasActive != nil {
			if current, err := hasActive(ctx); err == nil {
				active = current
			}
		}
		if err := guard.SetActive(ctx, active); err != nil && ctx.Err() == nil {
			fmt.Fprintf(os.Stderr, "kin: sleep guard: %v\n", err)
		}
		for {
			select {
			case <-ctx.Done():
				bus.Unsubscribe(sub)
				_ = guard.SetActive(context.Background(), false)
				return
			case msg, ok := <-sub:
				if !ok {
					// The bus closes a lagging subscriber. Release the
					// inhibitor before resubscribing so state is rebuilt.
					_ = guard.SetActive(context.Background(), false)
					goto resubscribe
				}
				switch msg.Kind {
				case "task_update", "task_deleted":
					if hasActive != nil {
						current, err := hasActive(ctx)
						if err != nil {
							continue
						}
						active = current
					} else if t, ok := msg.Data.(store.Task); ok {
						active = isActiveTaskStatus(t.Status)
					}
				default:
					continue
				}
				if err := guard.SetActive(ctx, active); err != nil && ctx.Err() == nil {
					fmt.Fprintf(os.Stderr, "kin: sleep guard: %v\n", err)
				}
			}
		}
	resubscribe:
		if ctx.Err() != nil {
			return
		}
	}
}

const (
	prReconcileInterval = 60 * time.Second
	prReconcileBatch    = 25
)

func runPRReconcile(ctx context.Context, svc *github.Service) {
	if svc == nil {
		return
	}
	ticker := time.NewTicker(prReconcileInterval)
	defer ticker.Stop()
	var lastLogged string
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_, err := svc.Reconcile(ctx, prReconcileBatch)
			if ctx.Err() != nil {
				return
			}
			msg := ""
			if err != nil {
				msg = err.Error()
			}
			if msg != lastLogged {
				lastLogged = msg
				if msg != "" {
					fmt.Fprintf(os.Stderr, "kin: github reconcile: %s\n", msg)
				} else {
					fmt.Fprintln(os.Stderr, "kin: github reconcile: recovered")
				}
			}
		}
	}
}

func runWorkerLeaseSweep(ctx context.Context, registry *workers.Registry) {
	if registry == nil {
		return
	}
	ticker := time.NewTicker(workers.DefaultLeaseTTL / 2)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			registry.Sweep()
		}
	}
}

const sessionPruneInterval = time.Hour

func runSessionPrune(ctx context.Context, accounts *authsvc.Service) {
	if accounts == nil {
		return
	}
	prune := func() {
		if _, err := accounts.PruneSessions(ctx); err != nil && ctx.Err() == nil {
			fmt.Fprintf(os.Stderr, "kin: session prune: %v\n", err)
		}
	}
	// Sweep once at startup: rows that expired while the daemon was down should
	// be gone from device lists by the time a person looks, not an hour later.
	prune()
	ticker := time.NewTicker(sessionPruneInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			prune()
		}
	}
}

func isActiveTaskStatus(status string) bool {
	switch status {
	case task.StatusQueued, task.StatusRunning, task.StatusWaitingApproval,
		task.StatusWaitingInput, task.StatusRetrying:
		return true
	default:
		return false
	}
}

func deviceLabel(st *store.Store, deviceID string) string {
	device, err := st.GetDevice(context.Background(), deviceID)
	if err != nil || strings.TrimSpace(device.Label) == "" {
		return deviceID
	}
	return strings.TrimSpace(device.Label)
}

func newTerminalManager(detectProfiles func() []terminal.Profile) *terminal.Manager {
	return terminal.NewManager(detectProfiles())
}

func networkMode(f ServeFlags) string {
	var parts []string
	if f.LAN {
		parts = append(parts, "lan")
	} else {
		parts = append(parts, "loopback")
	}
	if f.RelayURL != "" {
		parts = append(parts, "relay")
	}
	if f.Tailscale {
		if f.Funnel {
			parts = append(parts, "tailscale+funnel")
		} else {
			parts = append(parts, "tailscale")
		}
	}
	return strings.Join(parts, "+")
}

// listenerInfo is a named bound listener with display URLs.
type listenerInfo struct {
	name string
	ln   net.Listener
	url  string // base URL without token (for ui.base_url)
	open string // browser URL with the master token
	qr   string // full URL with token for QR
	// tls marks a listener that must be served with the Hub's certificate.
	tls bool
}

// rank: funnel/tsnet https > tsnet > relay > lan > loopback
func publicityRank(name, url string) int {
	if strings.HasPrefix(url, "https://") {
		return 5
	}
	switch name {
	case "tsnet":
		return 4
	case "relay":
		return 3
	case "lan":
		return 2
	case "loopback":
		return 1
	}
	return 0
}

func mostPublicURL(listeners []listenerInfo) string {
	best := ""
	bestR := -1
	for _, a := range listeners {
		if a.url == "" {
			continue
		}
		r := publicityRank(a.name, a.url)
		if r > bestR {
			bestR = r
			best = a.url
		}
	}
	return best
}

func mostPublicQR(listeners []listenerInfo) string {
	best := ""
	bestR := -1
	for _, a := range listeners {
		if a.qr == "" {
			continue
		}
		r := publicityRank(a.name, a.url)
		if r > bestR {
			bestR = r
			best = a.qr
		}
	}
	return best
}

func mostPublicOpen(listeners []listenerInfo) string {
	best := ""
	bestR := -1
	for _, a := range listeners {
		if a.open == "" {
			continue
		}
		r := publicityRank(a.name, a.url)
		if r > bestR {
			bestR = r
			best = a.open
		}
	}
	return best
}

func staticCacheControl(path string, serveIndex bool) string {
	switch {
	case strings.HasPrefix(path, "/assets/"):
		return "public, max-age=31536000, immutable"
	case serveIndex || path == "/manifest.webmanifest":
		return "no-cache"
	}
	return ""
}

func uiHandler() (http.Handler, error) {
	sub, err := fs.Sub(web.FS, "dist")
	if err != nil {
		return nil, fmt.Errorf("embed web: %w", err)
	}
	fileServer := http.FileServer(http.FS(sub))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// SPA fallback: serve index.html for non-file client routes.
		path := r.URL.Path
		serveIndex := path == "/" || path == "/index.html"
		if path != "/" && !strings.Contains(path, ".") {
			if f, err := sub.Open(strings.TrimPrefix(path, "/")); err == nil {
				_ = f.Close()
			} else {
				r = r.Clone(r.Context())
				r.URL.Path = "/"
				serveIndex = true
			}
		}
		if cc := staticCacheControl(path, serveIndex); cc != "" {
			w.Header().Set("Cache-Control", cc)
		}
		if path == "/manifest.webmanifest" {
			w.Header().Set("Content-Type", "application/manifest+json")
		}
		fileServer.ServeHTTP(w, r)
	}), nil
}
