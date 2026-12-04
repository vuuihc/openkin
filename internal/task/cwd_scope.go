package task

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/vuuihc/openkin/internal/fsroot"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
)

func (e *Engine) requireCwdForNonHolder(ctx context.Context, cwd, ownerUserID, executingDeviceID string) error {
	owner := strings.TrimSpace(ownerUserID)
	if owner == "" {
		return nil
	}
	user, err := e.store.GetUser(ctx, owner)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return fmt.Errorf("this account is no longer on this machine")
		}
		return fmt.Errorf("read the account behind this request: %w", err)
	}
	if store.ActsForHolder(remote.Principal{
		Kind:   remote.PrincipalUser,
		UserID: owner,
		Role:   user.Role,
	}) {
		return nil
	}
	if e.isRemoteDevice(executingDeviceID) {
		return fmt.Errorf(
			"only whoever holds this machine can send work to another machine; run the task in one of this machine's projects instead")
	}
	roots, err := e.store.ProjectRoots(ctx)
	if err != nil {
		return fmt.Errorf("read the projects on this machine: %w", err)
	}
	if fsroot.Contains(cwd, roots) {
		return nil
	}
	return fmt.Errorf(
		"cwd %q is not inside a project on this machine; ask the owner to add that directory as a project, then start the task in it",
		strings.TrimSpace(cwd))
}
