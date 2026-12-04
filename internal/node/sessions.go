package node

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/vuuihc/openkin/internal/agent"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

// SessionCatalog is the agent sessions that live on this machine, as this machine sees them: which providers keep a catalog at all, what those...
type SessionCatalog interface {
	// IDs names every agent this machine knows, in the order a listing should walk them.
	IDs() []string
	// ListSessions reads one provider's catalog, or reports agent.ErrSessionCatalogUnavailable when that provider has none.
	ListSessions(ctx context.Context, agentID string, q agent.SessionQuery) ([]agent.SessionInfo, error)
	// ReadSessionHistory reads one page of one recorded session.
	ReadSessionHistory(ctx context.Context, agentID, externalRef string, q agent.HistoryQuery) (agent.HistoryPage, error)
}

const (
	maxSessionsFrame = 768 << 10
	maxHistoryFrame  = 768 << 10
)

const (
	maxMessageID     = 256
	maxKind          = 64
	maxRole          = 64
	maxToolName      = 128
	maxSourceRev     = 128
	maxTitle         = 256
	maxCwd           = 1024
	maxSourceURI     = worker.MaxAgentHistorySource
	maxStatus        = 64
	maxContentDigest = 128
	maxSessionCursor = 512
	maxSessionError  = 512
)

func (r *Responder) sessions(ctx context.Context, asked worker.AgentSessionsParams) (worker.AgentSessionsResult, error) {
	if r.Sessions == nil {
		return worker.AgentSessionsResult{}, errNoSessionCatalog
	}
	limit := asked.Limit
	if limit <= 0 {
		limit = worker.MaxAgentQuery
	}
	named := strings.TrimSpace(asked.Agent)
	ids := []string{named}
	if named == "" {
		ids = r.Sessions.IDs()
	}

	result := worker.AgentSessionsResult{Sessions: []worker.AgentSession{}}
	size := 0
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if err := ctx.Err(); err != nil {
			return worker.AgentSessionsResult{}, err
		}
		sessions, err := r.Sessions.ListSessions(ctx, id, agent.SessionQuery{Limit: limit})
		if err != nil {
			if named == "" && errors.Is(err, agent.ErrSessionCatalogUnavailable) {
				continue
			}
			if result.Errors == nil {
				result.Errors = map[string]string{}
			}
			reason, _ := clipText(err.Error(), maxSessionError)
			result.Errors[clip(id, worker.MaxAgentID)] = reason
			continue
		}
		for _, session := range sessions {
			if len(result.Sessions) >= worker.MaxAgentSessions {
				result.Truncated = true
				return result, nil
			}
			one := wireAgentSession(session)
			encoded, err := json.Marshal(one)
			if err != nil {
				// A session that cannot be described is not a reason to fail a
				// listing of the ones that can.
				continue
			}
			if len(result.Sessions) > 0 && size+len(encoded) > maxSessionsFrame {
				result.Truncated = true
				return result, nil
			}
			size += len(encoded)
			result.Sessions = append(result.Sessions, one)
		}
	}
	return result, nil
}

func (r *Responder) sessionHistory(ctx context.Context, asked worker.AgentHistoryParams) (worker.AgentHistoryResult, error) {
	if r.Sessions == nil {
		return worker.AgentHistoryResult{}, errors.New("this machine cannot read its agent session history")
	}
	limit := asked.Limit
	if limit <= 0 {
		limit = worker.MaxAgentHistoryItems
	}
	page, err := r.Sessions.ReadSessionHistory(ctx, strings.TrimSpace(asked.Agent), strings.TrimSpace(asked.Ref),
		agent.HistoryQuery{
			Cursor: asked.Cursor, Before: asked.Before, Tail: asked.Tail, Limit: limit,
			SourceURI: asked.SourceURI,
		})
	if err != nil {
		return worker.AgentHistoryResult{}, err
	}
	result := worker.AgentHistoryResult{
		Items:      []worker.AgentHistoryItem{},
		NextCursor: clip(page.NextCursor, worker.MaxAgentHistoryCursor),
		PrevCursor: clip(page.PrevCursor, worker.MaxAgentHistoryCursor),
		SourceRev:  clip(page.SourceRev, maxSourceRev),
	}
	if asked.Tail || strings.TrimSpace(asked.Before) != "" {
		kept := make([]worker.AgentHistoryItem, 0, len(page.Items))
		size := 0
		firstCursor := ""
		for index := len(page.Items) - 1; index >= 0; index-- {
			item := page.Items[index]
			one := wireAgentHistoryItem(item)
			encoded, err := json.Marshal(one)
			if err != nil {
				continue
			}
			if len(kept) > 0 && (len(kept) >= worker.MaxAgentHistoryItems || size+len(encoded) > maxHistoryFrame) {
				break
			}
			size += len(encoded)
			kept = append(kept, one)
			firstCursor = item.Cursor
		}
		for left, right := 0, len(kept)-1; left < right; left, right = left+1, right-1 {
			kept[left], kept[right] = kept[right], kept[left]
		}
		result.Items = kept
		if firstCursor != "" {
			result.PrevCursor = clip(firstCursor, worker.MaxAgentHistoryCursor)
		}
		result.Truncated = len(kept) < len(page.Items)
		return result, nil
	}
	size := 0
	for _, item := range page.Items {
		if len(result.Items) >= worker.MaxAgentHistoryItems {
			break
		}
		one := wireAgentHistoryItem(item)
		encoded, err := json.Marshal(one)
		if err != nil {
			// A message that cannot be described is not a reason to fail a page
			// of the ones that can.
			continue
		}
		if len(result.Items) > 0 && size+len(encoded) > maxHistoryFrame {
			break
		}
		size += len(encoded)
		result.Items = append(result.Items, one)
	}
	if cutPage(page.Items, result.Items) {
		result.NextCursor = ""
		result.Truncated = true
	}
	return result, nil
}

// cutPage reports whether this machine dropped messages the provider returned.
func cutPage(read []agent.HistoryItem, sent []worker.AgentHistoryItem) bool {
	return len(read) > len(sent)
}

// wireAgentHistoryItem is one provider message in the protocol's own words.
// Every field is clipped here because this is where the wire size is decided.
func wireAgentHistoryItem(item agent.HistoryItem) worker.AgentHistoryItem {
	text, cut := clipText(item.Text, worker.MaxAgentHistoryText)
	one := worker.AgentHistoryItem{
		MessageID: clip(item.MessageID, maxMessageID),
		Kind:      clip(item.Kind, maxKind),
		Role:      clip(item.Role, maxRole),
		ToolName:  clip(item.ToolName, maxToolName),
		Text:      text,
		SourceRev: clip(item.SourceRev, maxSourceRev),
		Truncated: cut,
	}
	if !item.OccurredAt.IsZero() {
		one.OccurredAt = item.OccurredAt.UnixMilli()
	}
	return one
}

func wireAgentSession(session agent.SessionInfo) worker.AgentSession {
	// A title is prose, so it is cut on a rune boundary; the rest are fields a
	// console keys on, which clip cuts to a length the wire carries.
	title, _ := clipText(session.Title, maxTitle)
	out := worker.AgentSession{
		AgentID:       clip(session.AgentID, worker.MaxAgentID),
		ExternalRef:   clip(session.ExternalRef, worker.MaxSessionRef),
		SourceURI:     clip(session.SourceURI, maxSourceURI),
		Title:         title,
		Cwd:           clip(session.Cwd, maxCwd),
		Status:        clip(session.Status, maxStatus),
		SourceCursor:  clip(session.SourceCursor, maxSessionCursor),
		ContentDigest: clip(session.ContentDigest, maxContentDigest),
	}
	if len(session.Capabilities) > 0 {
		out.Capabilities = make([]string, 0, len(session.Capabilities))
		for _, capability := range session.Capabilities {
			out.Capabilities = append(out.Capabilities, string(capability))
		}
	}
	if !session.CreatedAt.IsZero() {
		out.CreatedAt = session.CreatedAt.UnixMilli()
	}
	if !session.UpdatedAt.IsZero() {
		out.UpdatedAt = session.UpdatedAt.UnixMilli()
	}
	return out
}

func clipText(text string, limit int) (string, bool) {
	if limit <= 0 {
		return "", text != ""
	}
	count := 0
	for index := range text {
		if count == limit {
			return text[:index], true
		}
		count++
	}
	return text, false
}

func clip(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return value[:limit]
}

var errNoSessionCatalog = errors.New("this machine does not list its agent sessions")
