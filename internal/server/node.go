package server

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/agent"
	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

// NodeTokenFile is where a Node looks for its device credential when the token is not passed on the command line.
func NodeTokenFile(stateDir string) string {
	return filepath.Join(stateDir, "node-token")
}

func resolveNodeToken(stateDir, flagToken string) (string, error) {
	if token := strings.TrimSpace(flagToken); token != "" {
		return token, nil
	}
	if token := strings.TrimSpace(os.Getenv("KIN_NODE_TOKEN")); token != "" {
		return token, nil
	}
	path := NodeTokenFile(stateDir)
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("no device token: pass --token, set KIN_NODE_TOKEN, or write %s "+
			"(run `kin hub node-token` on the Hub to get one)", path)
	}
	token := strings.TrimSpace(string(data))
	if token == "" {
		return "", fmt.Errorf("device token file %s is empty", path)
	}
	return token, nil
}

func buildNodeHello(ctx context.Context, version string, roots []string, reg *agent.Registry, allowYOLO bool, defaultAgent string) worker.Hello {
	label, _ := os.Hostname()
	return worker.Hello{
		Version:        worker.ProtocolVersion,
		WorkerID:       nodeIdentity(),
		Label:          label,
		Platform:       runtime.GOOS,
		Arch:           runtime.GOARCH,
		KinVersion:     version,
		Agents:         nodeAgents(reg, allowYOLO, defaultAgent),
		WorkspaceRoots: nodeWorkspaceRoots(ctx, roots),
		MaxConcurrent:  nodeMaxConcurrent(),
	}
}

func nodeWorkspaceRoots(ctx context.Context, roots []string) []worker.WorkspaceRoot {
	resolver := workspace.NewAnchorResolver()
	out := make([]worker.WorkspaceRoot, 0, len(roots))
	seen := make(map[string]bool, len(roots))
	add := func(root worker.WorkspaceRoot) {
		key := root.Path + "\x00" + root.RemoteURL + "\x00" + root.RelativePath
		if seen[key] {
			return
		}
		seen[key] = true
		out = append(out, root)
	}
	for _, root := range roots {
		anchor, checkout, err := resolver.DeriveAnchor(ctx, root)
		if err != nil {
			add(worker.WorkspaceRoot{Path: absoluteNodePath(root)})
			continue
		}
		if !anchor.Portable() {
			add(worker.WorkspaceRoot{Path: absoluteNodePath(root)})
			continue
		}
		add(worker.WorkspaceRoot{
			Path:         checkout,
			RemoteURL:    anchor.RemoteURL,
			RelativePath: anchor.RelativePath,
		})
	}
	return out
}

func absoluteNodePath(path string) string {
	if abs, err := filepath.Abs(strings.TrimSpace(path)); err == nil {
		return abs
	}
	return filepath.Clean(strings.TrimSpace(path))
}

func nodeAgents(reg *agent.Registry, allowYOLO bool, defaultAgent string) []worker.Agent {
	if reg == nil {
		return nil
	}
	infos := reg.List(context.Background(), defaultAgent)
	out := make([]worker.Agent, 0, len(infos))
	defaulted := false
	for _, info := range infos {
		modes := nodePermissionModes(reg, info.ID, allowYOLO)
		available, reason := info.Available, info.Reason
		if available && len(modes) == 0 {
			available = false
			reason = "this machine does not run dispatched turns with approvals bypassed; " +
				"start it with --allow-yolo to permit that"
		}
		models := make([]string, 0, len(info.Models))
		for _, model := range info.Models {
			if strings.TrimSpace(model.ID) != "" {
				models = append(models, model.ID)
			}
		}
		if len(models) > worker.MaxModels {
			models = models[:worker.MaxModels]
		}
		entry := worker.Agent{
			ID:              info.ID,
			Name:            info.Name,
			Kind:            string(info.Kind),
			Family:          agent.Family(info.ID),
			Transport:       agent.Transport(info.ID, info.Kind),
			Installed:       info.Installed,
			Available:       available,
			Reason:          reason,
			Models:          models,
			PermissionModes: modes,
		}
		if info.Default && available {
			entry.IsDefault = true
			defaulted = true
		}
		out = append(out, entry)
	}
	if !defaulted {
		for i := range out {
			if !out[i].Available {
				continue
			}
			if registration, ok := reg.Get(out[i].ID); !ok || registration.Runner == nil {
				continue
			}
			out[i].IsDefault = true
			break
		}
	}
	return out
}

func agentPermissionModes(reg *agent.Registry, id string) []string {
	registration, ok := reg.Get(id)
	if !ok {
		return nil
	}
	if adapter.AutoApprovesAll(registration.Runner, adapter.PermissionDefault) {
		// No approval channel at all: every mode is the same run.
		return []string{adapter.PermissionDefault}
	}
	out := []string{adapter.PermissionDefault}
	if !adapter.AutoApprovesAll(registration.Runner, adapter.PermissionAcceptEdits) {
		out = append(out, adapter.PermissionAcceptEdits)
	}
	return append(out, adapter.PermissionYOLO)
}

func nodePermissionModes(reg *agent.Registry, id string, allowYOLO bool) []string {
	registration, ok := reg.Get(id)
	if !ok {
		return nil
	}
	modes := agentPermissionModes(reg, id)
	out := make([]string, 0, len(modes))
	for _, mode := range modes {
		if adapter.AutoApprovesAll(registration.Runner, mode) && !allowYOLO {
			continue
		}
		out = append(out, mode)
	}
	return out
}

func nodeRoots(ctx context.Context, st *store.Store, extra []string) []string {
	seen := make(map[string]bool)
	roots := make([]string, 0, len(extra)+4)
	add := func(path string) {
		trimmed := strings.TrimSpace(path)
		if trimmed == "" {
			return
		}
		abs, err := filepath.Abs(trimmed)
		if err != nil {
			abs = filepath.Clean(trimmed)
		}
		if seen[abs] {
			return
		}
		seen[abs] = true
		roots = append(roots, abs)
	}
	if st != nil {
		if projectRoots, err := st.ProjectRoots(ctx); err == nil {
			for _, root := range projectRoots {
				add(root)
			}
		}
	}
	for _, root := range extra {
		add(root)
	}
	return roots
}

func resolveCheckoutRoot(stateDir, declared string) (string, error) {
	declared = strings.TrimSpace(declared)
	if strings.EqualFold(declared, "off") {
		return "", nil
	}
	if declared == "" {
		return filepath.Join(stateDir, "checkouts"), nil
	}
	abs, err := filepath.Abs(declared)
	if err != nil {
		return "", fmt.Errorf("--checkout-root %s: %w", declared, err)
	}
	return abs, nil
}

func ensureCheckoutRoot(root string) error {
	if strings.TrimSpace(root) == "" {
		return nil
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		return fmt.Errorf("cannot use %s as the checkout directory: %w", root, err)
	}
	return nil
}

func workRoots(ctx context.Context, st *store.Store, stateDir string, flags ServeFlags) (string, []string, error) {
	checkoutRoot, err := resolveCheckoutRoot(stateDir, flags.CheckoutRoot)
	if err != nil {
		return "", nil, err
	}
	if err := ensureCheckoutRoot(checkoutRoot); err != nil {
		// Not fatal: the machine still serves. UnresolvedRoots reports the same
		// directory again for the role that has to refuse work in it.
		warnToStderr("%v", err)
	}
	return checkoutRoot, nodeRoots(ctx, st, append([]string{checkoutRoot}, flags.NodeRoots...)), nil
}

// nodeIdentity is the id this Node presents. The Hub keys the device on the
// credential, not on this, so it only has to be stable and readable in logs.
func nodeIdentity() string {
	host, err := os.Hostname()
	if err != nil || strings.TrimSpace(host) == "" {
		return "kin-node"
	}
	return host
}

// agentRunners answers "can this machine run that agent" from the daemon's own
// registry, which is the same registry a local turn would use.
type agentRunners struct{ reg *agent.Registry }

func (a agentRunners) Runnable(ctx context.Context, agentID string) (adapter.Adapter, error) {
	if a.reg == nil {
		return nil, errors.New("this daemon has no agent registry")
	}
	registration, err := a.reg.GetRunnable(ctx, agentID)
	if err != nil {
		return nil, err
	}
	if registration.Runner == nil {
		return nil, fmt.Errorf("agent %s cannot run here", agentID)
	}
	return registration.Runner, nil
}

func nodeMaxConcurrent() int {
	return 4
}

func nodeReconnectGrace() time.Duration {
	raw := strings.TrimSpace(os.Getenv("KIN_NODE_RECONNECT_GRACE"))
	if raw == "" {
		return node.DefaultReconnectGrace
	}
	parsed, err := time.ParseDuration(raw)
	if err != nil || parsed < time.Second || parsed > time.Hour {
		warnToStderr("ignoring KIN_NODE_RECONNECT_GRACE=%q: need a duration between 1s and 1h", raw)
		return node.DefaultReconnectGrace
	}
	return parsed
}

func runNode(ctx context.Context, version string, flags ServeFlags, st *store.Store, reg *agent.Registry, executor *node.Executor, approvals *node.ApprovalRelay, responder *node.Responder, refresh <-chan struct{}, routineNotify *node.RoutineNotifyForwarder) error {
	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	token, err := resolveNodeToken(stateDir, flags.NodeToken)
	if err != nil {
		return err
	}

	warn := func(format string, args ...any) {
		fmt.Fprintf(os.Stderr, "kin: node: "+format+"\n", args...)
	}

	roots := executor.Roots
	hello := func() worker.Hello {
		defaultAgent := ""
		if v, err := st.GetSetting(ctx, "agent.default"); err != nil {
			// A missing key means "no preference", which is a normal state.
			// Anything else is a store problem worth saying out loud.
			if !errors.Is(err, store.ErrNotFound) && ctx.Err() == nil {
				warn("read agent.default: %v", err)
			}
		} else {
			defaultAgent = strings.TrimSpace(v)
		}
		return buildNodeHello(ctx, version, roots, reg, flags.AllowYOLO, defaultAgent)
	}
	first := hello()
	if err := first.Validate(); err != nil {
		return fmt.Errorf("cannot describe this machine to the hub: %w", err)
	}

	attachments, err := node.NewAttachmentFetcher(flags.HubURL, token, filepath.Join(stateDir, "attachments"))
	if err != nil {
		return fmt.Errorf("cannot fetch attachments from the hub: %w", err)
	}
	attachments.Warn = warn
	executor.Attachments = attachments

	fmt.Fprintf(os.Stderr, "kin: node %s → %s (%d agents, %d roots)\n",
		first.Label, flags.HubURL, len(first.Agents), len(roots))
	if len(roots) == 0 {
		fmt.Fprintln(os.Stderr, "kin: node: no project roots on this machine, so dispatched work will be refused; "+
			"add a project in the console or pass --root")
	}
	for _, root := range executor.UnresolvedRoots() {
		warn("root %s is not a directory this machine can reach; work in it will be refused", root)
	}

	return node.Run(ctx, node.ClientConfig{
		HubURL:  flags.HubURL,
		Token:   token,
		Hello:   hello,
		Refresh: refresh,
		OnFrame: func(frameCtx context.Context, frame worker.Frame) error {
			switch frame.Kind {
			case "approval.status", "approval.decision":
				return approvals.Handle(frameCtx, frame)
			case "query":
				return responder.Handle(frameCtx, frame)
			case "routine.notify.ack":
				// The Hub accepted a routine report; drop the copy this machine
				// was holding so the next reconnect does not replay it.
				routineNotify.HandleAck(frame)
				return nil
			default:
				return executor.Handle(ctx, frame)
			}
		},
		OnReady: func(send node.WriteFunc) {
			executor.SetSender(send)
			approvals.SetSender(send)
			responder.SetSender(send)
			routineNotify.SetSender(send)
		},
		OnHelloAck: func(ack worker.HelloAck) {
			routineNotify.SetSupported(ack.RoutineNotify)
		},
		Warn: warn,
	})
}
