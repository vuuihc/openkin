package github

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/toolpath"
)

func TestLiveGitHubLookup(t *testing.T) {
	if testing.Short() || strings.TrimSpace(os.Getenv("KIN_GITHUB_LIVE")) == "" {
		t.Skip("set KIN_GITHUB_LIVE=1 to run checks that need network/login")
	}
	bin, err := ResolveGH()
	if err != nil {
		t.Fatalf("ResolveGH: %v", err)
	}
	if reason := toolpath.Refuse(bin.Path); reason != "" {
		t.Fatalf("refused wrapper %q: %s", bin.Path, reason)
	}

	ctx := context.Background()
	repo := Repo{Owner: "cli", Name: "cli"}
	for _, tc := range []struct {
		name   string
		reader apiRunner
		source string
	}{
		{SourceGH, ghReader{client: GHClient{Bin: bin, Timeout: 45 * time.Second}}, SourceGH},
		{SourceAnonymous, newHTTPReader(), SourceAnonymous},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res, err := lookup(ctx, tc.reader, repo, "kin-live-check-no-such-branch")
			if tc.source == SourceAnonymous && errors.Is(err, ErrRateLimited) {
				t.Skip("anonymous rate limit spent")
			}
			if err != nil || res.PR != nil || res.Source != tc.source {
				t.Fatalf("absent=%+v err=%v", res, err)
			}
			res, err = lookup(ctx, tc.reader, repo, "trunk")
			if err != nil {
				t.Fatalf("trunk: %v", err)
			}
			if res.PR == nil {
				t.Skip("no open PR against cli:trunk")
			}
			if res.PR.Number == nil || *res.PR.Number <= 0 || !strings.HasPrefix(res.PR.URL, "https://github.com/cli/cli/pull/") {
				t.Fatalf("PR=%+v", res.PR)
			}
		})
	}
}
