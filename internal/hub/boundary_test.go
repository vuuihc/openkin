package hub_test

import (
	"os/exec"
	"strings"
	"testing"
)

const modulePrefix = "github.com/vuuihc/openkin/"

func listImports(t *testing.T, pkg string) []string {
	t.Helper()
	out, err := exec.Command("go", "list", "-f", "{{join .Imports \"\\n\"}}", pkg).Output()
	if err != nil {
		var stderr string
		if ee, ok := err.(*exec.ExitError); ok {
			stderr = strings.TrimSpace(string(ee.Stderr))
		}
		t.Fatalf("go list %s: %v\n%s", pkg, err, stderr)
	}
	var imports []string
	for _, line := range strings.Split(string(out), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			imports = append(imports, line)
		}
	}
	return imports
}

func moduleImports(t *testing.T, pkg string) []string {
	t.Helper()
	var inModule []string
	for _, imp := range listImports(t, pkg) {
		if strings.HasPrefix(imp, modulePrefix) {
			inModule = append(inModule, imp)
		}
	}
	return inModule
}

func TestProtocolPackageIsALeaf(t *testing.T) {
	const pkg = modulePrefix + "internal/remote/worker"
	if got := moduleImports(t, pkg); len(got) > 0 {
		t.Fatalf("%s must import nothing else in this module (ADR 0025 D5), but imports:\n  %s",
			pkg, strings.Join(got, "\n  "))
	}
}
