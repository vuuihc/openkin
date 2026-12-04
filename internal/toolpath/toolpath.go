// Package toolpath resolves external executables that Kin is willing to run.
package toolpath

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// ErrUnavailable means no executable Kin is willing to run was found.
var ErrUnavailable = errors.New("no usable executable found")

// SessionShimComponent is the path component under which the desktop app installs a per-session wrapper for a command-line tool.
const SessionShimComponent = "gh-session-bin"

const stateDirComponent = ".lody"

// Spec describes one executable and where to look for it.
type Spec struct {
	// Name is the file name to resolve, e.g. "git".
	Name string
	// EnvVar optionally names an environment variable holding an explicit path, tried before everything else.
	EnvVar string
	// Known are absolute candidates in preference order, tried before PATH.
	Known []string
}

// Resolve returns an absolute path to an executable Kin is willing to run, or an error wrapping ErrUnavailable that names the places it...
func Resolve(spec Spec) (string, error) {
	if spec.EnvVar != "" {
		if override := strings.TrimSpace(os.Getenv(spec.EnvVar)); override != "" {
			resolved, reason := accept(override)
			if reason != "" {
				return "", fmt.Errorf("%w: %s=%s: %s", ErrUnavailable, spec.EnvVar, override, reason)
			}
			return resolved, nil
		}
	}

	searched := append([]string{}, spec.Known...)
	for _, known := range spec.Known {
		if resolved, reason := accept(known); reason == "" {
			return resolved, nil
		}
	}
	if found, ok := fromPath(os.Getenv("PATH"), spec.Name, &searched); ok {
		return found, nil
	}
	return "", fmt.Errorf("%w (looked in %s)", ErrUnavailable, strings.Join(searched, ", "))
}

func accept(path string) (string, string) {
	if reason := Refuse(path); reason != "" {
		return "", reason
	}
	if !isExecutableFile(path) {
		return "", "not an executable file"
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", "no absolute form: " + err.Error()
	}
	return abs, ""
}

func fromPath(pathEnv, name string, searched *[]string) (string, bool) {
	for _, dir := range filepath.SplitList(pathEnv) {
		if dir == "" || Refuse(dir) != "" {
			continue
		}
		entry := filepath.Join(dir, name)
		*searched = append(*searched, entry)
		if resolved, reason := accept(entry); reason == "" {
			return resolved, true
		}
	}
	return "", false
}

// FilterPATH returns pathEnv with the refused directories removed.
func FilterPATH(pathEnv string) string {
	var kept []string
	for _, dir := range filepath.SplitList(pathEnv) {
		if dir == "" || !filepath.IsAbs(dir) || Refuse(dir) != "" {
			continue
		}
		kept = append(kept, dir)
	}
	return strings.Join(kept, string(filepath.ListSeparator))
}

const fallbackPATH = "/usr/bin:/bin:/usr/sbin:/sbin"

var helperEnvVars = map[string]bool{
	"GIT_EXEC_PATH":     true,
	"GIT_CONFIG":        true,
	"GIT_CONFIG_SYSTEM": true,
	"GIT_CONFIG_GLOBAL": true,
	"GIT_ASKPASS":       true,
	"GIT_SSH":           true,
	"GIT_SSH_COMMAND":   true,
	"GIT_PROXY_COMMAND": true,
	"SSH_ASKPASS":       true,
}

func injectedConfig(name string) bool {
	switch name {
	case "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS":
		return true
	}
	return strings.HasPrefix(name, "GIT_CONFIG_KEY_") ||
		strings.HasPrefix(name, "GIT_CONFIG_VALUE_")
}

func namesRefusedProduct(value string) bool {
	folded := foldCase(value)
	if strings.Contains(folded, foldCase(SessionShimComponent)) {
		return true
	}
	for _, part := range strings.Split(folded, string(filepath.Separator)) {
		if part == foldCase(stateDirComponent) {
			return true
		}
	}
	return false
}

func helperValueRefused(value string) bool {
	if expanded := expandHome(value); filepath.IsAbs(expanded) {
		if Refuse(expanded) != "" {
			return true
		}
	}
	return namesRefusedProduct(value)
}

func expandHome(value string) string {
	if value != "~" && !strings.HasPrefix(value, "~/") {
		return value
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return value
	}
	if value == "~" {
		return home
	}
	return filepath.Join(home, value[len("~/"):])
}

// SanitizeEnv returns env with PATH filtered, ready to hand to a child process.
func SanitizeEnv(env []string) []string {
	// The injected configuration is all-or-nothing, so it is decided before any
	// of it is copied: half of a count-bounded set is a different configuration.
	dropInjected := false
	for _, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if ok && injectedConfig(name) && namesRefusedProduct(value) {
			dropInjected = true
			break
		}
	}

	out := make([]string, 0, len(env))
	for _, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if !ok {
			out = append(out, entry)
			continue
		}
		if name == "PATH" {
			filtered := FilterPATH(value)
			if filtered == "" {
				filtered = fallbackPATH
			}
			out = append(out, name+"="+filtered)
			continue
		}
		if dropInjected && injectedConfig(name) {
			continue
		}
		if helperEnvVars[name] && helperValueRefused(value) {
			continue
		}
		out = append(out, entry)
	}
	return out
}

// Refuse returns a human-readable reason to refuse a path, or "" to accept.
func Refuse(path string) string {
	for _, candidate := range []string{filepath.Clean(path), resolveSymlinks(path)} {
		if candidate == "" {
			continue
		}
		if abs, err := filepath.Abs(candidate); err == nil {
			candidate = abs
		}
		for _, part := range strings.Split(candidate, string(filepath.Separator)) {
			if foldCase(part) == SessionShimComponent {
				return "refusing a per-session wrapper installed by another product; " +
					"local projects are meant to use native authentication"
			}
		}
		if home, err := os.UserHomeDir(); err == nil {
			root := filepath.Join(home, stateDirComponent)
			if within(root, candidate) || within(resolveSymlinks(root), candidate) {
				return "refusing a binary inside another product's state directory"
			}
		}
	}
	return ""
}

func foldCase(s string) string {
	if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
		return strings.ToLower(s)
	}
	return s
}

func resolveSymlinks(path string) string {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return ""
	}
	return resolved
}

// within reports whether path is root itself or sits underneath it.
func within(root, path string) bool {
	rel, err := filepath.Rel(foldCase(root), foldCase(path))
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	return runtime.GOOS == "windows" || info.Mode().Perm()&0o111 != 0
}
