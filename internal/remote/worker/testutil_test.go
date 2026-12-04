package worker

import (
	"strings"
	"testing"
)

type validatable interface {
	Validate() error
}

type valCase struct {
	name    string
	v       validatable
	wantErr string
	anyErr  bool
}

func checkValidations(t *testing.T, cases []valCase) {
	t.Helper()
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.v.Validate()
			if tc.wantErr == "" && !tc.anyErr {
				if err != nil {
					t.Fatalf("Validate() = %v, want nil", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("Validate() = nil, want error (%q)", tc.wantErr)
			}
			if tc.wantErr != "" && !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("Validate() = %q, want %q", err, tc.wantErr)
			}
		})
	}
}

func longStr(n int) string { return strings.Repeat("x", n) }

func validHello() Hello {
	return Hello{
		Version:  ProtocolVersion,
		WorkerID: "device-1",
		Agents: []Agent{{
			ID: "claude-code", Installed: true, Available: true,
			Version: "2.1.0", Models: []string{"sonnet"},
		}},
		WorkspaceRoots: []WorkspaceRoot{{
			Path: "/Users/me/code/openkin", RemoteURL: "github.com/vuuihc/openkin", RelativePath: "internal",
		}},
		MaxConcurrent: 2,
	}
}

func validDispatch() Dispatch {
	return Dispatch{
		TurnID: "turn-1", TaskID: "task-1", Agent: "claude-code",
		Cwd: "/code/kin", Prompt: "fix the failing test", PermissionMode: "default",
	}
}
