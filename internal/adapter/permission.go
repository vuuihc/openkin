package adapter

// Session-level permission modes.
const (
	// PermissionDefault asks before risky tools (Claude MCP bridge, Codex defaults).
	PermissionDefault = "default"
	// PermissionAcceptEdits auto-accepts file edits; other tools may still prompt.
	PermissionAcceptEdits = "accept_edits"
	// PermissionYOLO bypasses agent permission prompts (operator-trusted / sandboxed envs).
	PermissionYOLO = "yolo"
)

// NormalizePermissionMode returns a known mode or PermissionDefault.
func NormalizePermissionMode(mode string) string {
	switch mode {
	case PermissionAcceptEdits, PermissionYOLO, PermissionDefault:
		return mode
	case "acceptEdits", "accept-edits":
		return PermissionAcceptEdits
	case "bypass", "bypassPermissions", "dangerously-skip-permissions":
		return PermissionYOLO
	default:
		return PermissionDefault
	}
}

// ValidPermissionMode reports whether mode is a recognized value.
func ValidPermissionMode(mode string) bool {
	switch mode {
	case "", PermissionDefault, PermissionAcceptEdits, PermissionYOLO,
		"acceptEdits", "accept-edits", "bypass", "bypassPermissions":
		return true
	default:
		return false
	}
}

// autoApprover is implemented by an adapter that can say what a permission mode
// really does for its agent, rather than what the mode is called.
type autoApprover interface {
	AutoApprovesAll(mode string) bool
}

// AutoApprovesAll reports whether running a with mode leaves nobody able to approve anything: every tool call the agent makes executes...
func AutoApprovesAll(a Adapter, mode string) bool {
	if reporter, ok := a.(autoApprover); ok {
		return reporter.AutoApprovesAll(mode)
	}
	return NormalizePermissionMode(mode) == PermissionYOLO
}
