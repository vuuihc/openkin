package worker

import "strings"

// MaxAttachmentName bounds a stored upload name.
const MaxAttachmentName = 128

// SafeAttachmentName reports whether a stored upload name can serve as one path element.
func SafeAttachmentName(name string) bool {
	if name == "" || len(name) > MaxAttachmentName || name == "." || name == ".." {
		return false
	}
	if strings.ContainsAny(name, `/\`) || strings.Contains(name, "..") {
		return false
	}
	if strings.ContainsAny(name, "\x00\n\r") {
		return false
	}
	return true
}

// SafeTaskID reports whether a task id can serve as a directory name.
func SafeTaskID(id string) bool {
	if id == "" || len(id) > MaxTaskID || id == "." || id == ".." {
		return false
	}
	for _, r := range id {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case r == '-', r == '_', r == '.':
		default:
			return false
		}
	}
	return true
}
