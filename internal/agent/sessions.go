package agent

import (
	"context"
	"errors"
	"time"
)

var ErrSessionCatalogUnavailable = errors.New("session catalog unavailable")

const (
	CapabilitySessionList          Capability = "session_list"
	CapabilitySessionInspect       Capability = "session_inspect"
	CapabilitySessionHistoryRead   Capability = "session_history_read"
	CapabilitySessionAttach        Capability = "session_attach"
	CapabilitySessionContextExport Capability = "session_context_export"
)

// SessionQuery bounds a provider-owned session discovery request.
type SessionQuery struct {
	Cursor string
	Limit  int
	Query  string
	Cwd    string
}

// SessionInfo is the API-safe metadata for one provider-owned session.
type SessionInfo struct {
	AgentID       string
	ExternalRef   string
	SourceURI     string
	Title         string
	Cwd           string
	Status        string
	Capabilities  []Capability
	SourceCursor  string
	ContentDigest string
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// HistoryQuery requests a bounded page from a provider-owned history source.
type HistoryQuery struct {
	Cursor string
	Before string
	Tail   bool
	Limit  int
	// SourceURI is where the caller last saw this session's source.
	SourceURI string
}

// HistoryPage is a normalized view over provider-owned history.
type HistoryPage struct {
	Items      []HistoryItem
	NextCursor string
	// PrevCursor names the position of the first item in this page: passing it back as Before yields the messages immediately older than this page.
	PrevCursor string
	SourceRev  string
}

// HistoryItem is one bounded provider message suitable for UI rendering.
type HistoryItem struct {
	AgentID     string
	ExternalRef string
	MessageID   string
	Kind        string
	Role        string
	ToolName    string
	Text        string
	OccurredAt  time.Time
	SourceRev   string
	// Cursor is this item's own position in the provider source, in the same vocabulary as HistoryQuery.
	Cursor string
	// Truncated reports that Text is the beginning of a longer message: the provider's own cap was reached, so the rest of what the agent wrote is not in this item.
	Truncated bool
}

// SessionCatalog is an optional provider integration for discovery and read-only history access.
type SessionCatalog interface {
	List(context.Context, SessionQuery) ([]SessionInfo, error)
	Inspect(context.Context, string) (SessionInfo, error)
	ReadHistory(context.Context, string, HistoryQuery) (HistoryPage, error)
}
