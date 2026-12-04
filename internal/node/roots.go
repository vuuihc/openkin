package node

import (
	"strings"

	"github.com/vuuihc/openkin/internal/fsroot"
)

type rootSet []string

func (rs rootSet) declared() []string {
	if len(rs) == 0 {
		return nil
	}
	out := make([]string, 0, len(rs))
	for _, root := range rs {
		if trimmed := strings.TrimSpace(root); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

// resolved is the roots as the filesystem really has them. A root that has been
// renamed or unmounted is left out, which fails closed: work in it is refused.
func (rs rootSet) resolved() []string {
	return fsroot.ResolveAll(rs)
}

func (rs rootSet) contains(path string) bool {
	return fsroot.Contains(path, rs)
}
