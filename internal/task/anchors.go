package task

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/vuuihc/openkin/internal/store"
)

// errWorkspaceUnresolvable means the device that was asked to run a turn cannot
// resolve the task's workspace.
var errWorkspaceUnresolvable = errors.New("the device cannot resolve this task's workspace")

func (e *Engine) newTaskAnchor(ctx context.Context, req CreateRequest, now int64) string {
	if anchorID := strings.TrimSpace(req.WorkspaceAnchorID); anchorID != "" {
		return anchorID
	}
	return e.workspaceAnchorFor(ctx, req.Cwd, req.ExecutingDeviceID, now)
}

func (e *Engine) workspaceAnchorFor(ctx context.Context, cwd, deviceID string, now int64) string {
	cwd = strings.TrimSpace(cwd)
	if cwd == "" || e.store == nil {
		return ""
	}
	if e.isRemoteDevice(deviceID) {
		anchor, _, ok, err := e.store.MatchDeviceRoot(ctx, deviceID, cwd, now)
		if err != nil || !ok {
			return ""
		}
		return anchor.ID
	}

	self := e.selfDevice()
	if self == "" {
		return ""
	}
	anchor, checkout, err := e.anchors.DeriveAnchor(ctx, cwd)
	if err != nil {
		return ""
	}
	if anchor.Portable() {
		stored, err := e.store.EnsureGitAnchor(ctx, anchor.RemoteURL, anchor.RelativePath, now)
		if err != nil {
			return ""
		}
		if err := e.store.SetAnchorRoot(ctx, stored.ID, self, checkout, now); err != nil {
			return ""
		}
		return stored.ID
	}
	stored, err := e.store.EnsureDeviceAnchor(ctx, self, cwd, now)
	if err != nil {
		return ""
	}
	return stored.ID
}

func (e *Engine) dispatchCwd(ctx context.Context, t store.Task) (string, error) {
	if strings.TrimSpace(t.WorkspaceAnchorID) == "" {
		return t.EffectiveCwd(), nil
	}
	anchor, err := e.store.GetWorkspaceAnchor(ctx, t.WorkspaceAnchorID)
	if err != nil {
		return "", fmt.Errorf("resolve workspace anchor: %w", err)
	}
	path, ok, err := e.store.ResolveAnchorPath(ctx, anchor, t.ExecutingDeviceID)
	if err != nil {
		return "", err
	}
	if !ok {
		devices, _ := e.store.DevicesWithAnchor(ctx, anchor)
		where := "no device has reported it"
		if len(devices) > 0 {
			where = "it is on " + strings.Join(devices, ", ")
		}
		return "", fmt.Errorf("%w: %s — %s", errWorkspaceUnresolvable,
			describeAnchor(anchor), where)
	}
	return path, nil
}

// RemoteWorkspaceCwd returns the directory that names a task's workspace on the machine that runs it.
func (e *Engine) RemoteWorkspaceCwd(ctx context.Context, t store.Task) (string, bool, error) {
	if !e.RunsElsewhere(t) {
		return "", false, nil
	}
	cwd, err := e.dispatchCwd(ctx, t)
	if err != nil {
		return "", true, err
	}
	return cwd, true, nil
}

func (e *Engine) noteUnanchoredRemoteTurn(ctx context.Context, t store.Task, executionID string) {
	name := t.ExecutingDeviceID
	if device, err := e.store.GetDevice(ctx, t.ExecutingDeviceID); err == nil {
		if label := strings.TrimSpace(device.Label); label != "" {
			name = label
		}
	}
	payload, err := json.Marshal(map[string]string{"message": fmt.Sprintf(
		"no workspace identity for this turn: %s runs it at %s, the path this task was created with, "+
			"which only that machine's own roots can vouch for", name, t.EffectiveCwd())})
	if err != nil {
		return
	}
	if ev, err := e.persistRunEvent(ctx, t.ID, executionID, "meta", payload); err == nil {
		e.bus.PublishEvent(ev)
	}
}

// describeAnchor says which workspace in the words a user would use.
func describeAnchor(anchor store.WorkspaceAnchor) string {
	if anchor.Kind == store.AnchorGitRemote {
		if anchor.RelativePath == "" || anchor.RelativePath == store.AnchorRepoRoot {
			return anchor.RemoteURL
		}
		return anchor.RemoteURL + " (" + anchor.RelativePath + ")"
	}
	return "the directory this task was created in"
}

// selfDevice is this daemon's device id, or "" when it has none.
func (e *Engine) selfDevice() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return strings.TrimSpace(e.selfDeviceID)
}
