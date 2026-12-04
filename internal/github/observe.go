package github

import (
	"context"
	"fmt"
)

// ObserveHere answers one branch's pull request from this machine.
func ObserveHere(ctx context.Context, repo Repo, branch string) (LookupResult, error) {
	var ghErr error
	if client, err := ResolveGH(); err == nil {
		res, err := lookup(ctx, ghReader{client: GHClient{Bin: client}}, repo, branch)
		if err == nil {
			return res, nil
		}
		ghErr = err
	} else {
		ghErr = err
	}

	res, anonErr := lookup(ctx, newHTTPReader(), repo, branch)
	if anonErr == nil {
		return res, nil
	}
	if ghErr != nil {
		return LookupResult{}, fmt.Errorf("%w: gh: %w; anonymous: %w", errBothFailed, ghErr, anonErr)
	}
	return LookupResult{}, fmt.Errorf("%w: anonymous: %w", errBothFailed, anonErr)
}
