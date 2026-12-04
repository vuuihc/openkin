// Package fsroot answers one question: is this directory inside one of the directories a machine agreed to work in?
package fsroot

import (
	"errors"
	"path/filepath"
	"strings"
)

// Resolve returns path with every symlink along it followed.
func Resolve(path string) (string, error) {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return "", errors.New("fsroot: empty path")
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", err
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	return filepath.Clean(real), nil
}

// ResolveAll returns roots as the filesystem really has them.
func ResolveAll(roots []string) []string {
	var out []string
	for _, root := range roots {
		real, err := Resolve(root)
		if err != nil {
			continue
		}
		out = append(out, real)
	}
	return out
}

// Within reports whether an already-resolved path is inside one of the already-resolved roots.
func Within(resolved string, roots []string) bool {
	for _, root := range roots {
		if resolved == root || strings.HasPrefix(resolved, root+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

// Contains resolves path and reports whether it is inside one of the declared roots, which are resolved here too.
func Contains(path string, roots []string) bool {
	target, err := Resolve(path)
	if err != nil {
		return false
	}
	return Within(target, ResolveAll(roots))
}
