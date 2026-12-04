package acp

import (
	"encoding/json"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/adapter"
)

const (
	updateUserMessageChunk     = "user_message_chunk"
	updateAgentMessageChunk    = "agent_message_chunk"
	updateAgentThoughtChunk    = "agent_thought_chunk"
	updateToolCall             = "tool_call"
	updateToolCallUpdate       = "tool_call_update"
	updatePlan                 = "plan"
	updateAvailableCommands    = "available_commands_update"
	updateCurrentMode          = "current_mode_update"
	updateConfigOption         = "config_option_update"
	updateSessionInfo          = "session_info_update"
	updateUsage                = "usage_update"
	updateNotice               = "notice"
	updateCompaction           = "compaction_update"
	updateCompactionChunk      = "compaction_summary_chunk"
	toolStatusCompleted        = "completed"
	toolStatusFailed           = "failed"
	toolStatusPending          = "pending"
	toolStatusInProgress       = "in_progress"
	compactionCode             = "context_compacted"
	messageRoleReasoning       = "reasoning"
	messagePhaseProgress       = "progress"
	messagePhaseCompaction     = "compaction"
	rawOutputStreamName        = "acp"
	maxToolOutputBytes         = 64 * 1024
	maxNoticeTextBytes         = 8 * 1024
	updateKindField            = sessionUpdateK
	fallbackUnknownUpdateLabel = "session update"
)

type contentBlock struct {
	Type     string          `json:"type"`
	Text     string          `json:"text"`
	MimeType string          `json:"mimeType"`
	Data     string          `json:"data"`
	URI      string          `json:"uri"`
	Resource json.RawMessage `json:"resource"`
}

// contentChunk is the payload of the three streaming update kinds.
type contentChunk struct {
	Content   contentBlock `json:"content"`
	MessageID string       `json:"messageId"`
	// CompactionID is set on `compaction_summary_chunk`: it is the only thing that joins a chunk to the update that settles it.
	CompactionID string `json:"compactionId"`
	// Meta is the protocol's extension field.
	Meta json.RawMessage `json:"_meta"`
}

type toolCall struct {
	ToolCallID string          `json:"toolCallId"`
	Title      string          `json:"title"`
	Kind       string          `json:"kind"`
	Status     string          `json:"status"`
	RawInput   json.RawMessage `json:"rawInput"`
	RawOutput  json.RawMessage `json:"rawOutput"`
	Content    []toolContent   `json:"content"`
	Meta       json.RawMessage `json:"_meta"`
	Locations  []struct {
		Path string `json:"path"`
		Line *int   `json:"line"`
	} `json:"locations"`
}

// claudeMeta is the part of `_meta` the claude adapter fills in: the tool's own
// name, and — for work a subagent did — the call that spawned it.
type claudeMeta struct {
	ToolName        string `json:"toolName"`
	ParentToolUseID string `json:"parentToolUseId"`
}

func claudeMetaOf(meta json.RawMessage) claudeMeta {
	if len(meta) == 0 {
		return claudeMeta{}
	}
	var decoded struct {
		ClaudeCode claudeMeta `json:"claudeCode"`
	}
	if err := json.Unmarshal(meta, &decoded); err != nil {
		return claudeMeta{}
	}
	decoded.ClaudeCode.ToolName = strings.TrimSpace(decoded.ClaudeCode.ToolName)
	decoded.ClaudeCode.ParentToolUseID = strings.TrimSpace(decoded.ClaudeCode.ParentToolUseID)
	return decoded.ClaudeCode
}

func parentToolUseID(meta json.RawMessage) string {
	return claudeMetaOf(meta).ParentToolUseID
}

// toolContent is one item of a tool call's output: a content block, a file
// diff, or a reference to a terminal Kin never created.
type toolContent struct {
	Type    string       `json:"type"`
	Content contentBlock `json:"content"`
	Path    string       `json:"path"`
	OldText *string      `json:"oldText"`
	NewText string       `json:"newText"`
}

type planUpdate struct {
	Entries []struct {
		Content  string `json:"content"`
		Priority string `json:"priority"`
		Status   string `json:"status"`
	} `json:"entries"`
}

type usageUpdate struct {
	Used int `json:"used"`
	Size int `json:"size"`
	Cost *struct {
		Amount   float64 `json:"amount"`
		Currency string  `json:"currency"`
	} `json:"cost"`
}

func mapUpdate(update json.RawMessage) []adapter.Event {
	var head struct {
		Kind string `json:"sessionUpdate"`
	}
	if err := json.Unmarshal(update, &head); err != nil {
		return nil
	}
	switch head.Kind {
	case updateUserMessageChunk:
		return chunkEvents(update, "user", "")
	case updateAgentMessageChunk:
		return chunkEvents(update, "assistant", "")
	case updateAgentThoughtChunk:
		return chunkEvents(update, messageRoleReasoning, messagePhaseProgress)
	case updateCompactionChunk:
		return chunkEvents(update, "assistant", messagePhaseCompaction)
	case updateToolCall:
		return toolCallEvents(update)
	case updateToolCallUpdate:
		return toolCallUpdateEvents(update)
	case updatePlan:
		return planEvents(update)
	case updateUsage:
		return usageEvents(update)
	case updateSessionInfo:
		return sessionInfoEvents(update)
	case updateAvailableCommands:
		return noticeEvents(update, "available commands", "the agent's command list changed")
	case updateCurrentMode:
		return currentModeEvents(update)
	case updateConfigOption:
		return configOptionEvents(update)
	case updateNotice:
		return noticeEvents(update, "", "")
	case updateCompaction:
		return compactionEvents(update)
	default:
		return nil
	}
}

func chunkEvents(raw json.RawMessage, role, phase string) []adapter.Event {
	var chunk contentChunk
	if err := json.Unmarshal(raw, &chunk); err != nil {
		return nil
	}
	if chunk.Content.Type != "text" {
		return rawContentEvents(raw)
	}
	payload := map[string]any{
		"role":    role,
		"content": []map[string]string{{"type": "text", "text": chunk.Content.Text}},
		"partial": true,
	}
	if phase != "" {
		payload["phase"] = phase
	}
	if chunk.MessageID != "" {
		payload["message_id"] = chunk.MessageID
	}
	if phase == messagePhaseCompaction && chunk.CompactionID != "" {
		payload["compaction_id"] = chunk.CompactionID
	}
	if parent := parentToolUseID(chunk.Meta); parent != "" {
		payload["parent_tool_use_id"] = parent
		payload["sidechain"] = true
		if role == "assistant" {
			payload["phase"] = messagePhaseProgress
		}
	}
	return []adapter.Event{{Type: "message", Payload: mustMarshal(payload)}}
}

func rawContentEvents(raw json.RawMessage) []adapter.Event {
	return []adapter.Event{{
		Type:    "raw_output",
		Payload: mustMarshal(map[string]any{"line": string(raw), "stream": rawOutputStreamName}),
	}}
}

// toolCallEvents maps a new tool call to the Kin event the console merges into
// a step.
func toolCallEvents(raw json.RawMessage) []adapter.Event {
	var call toolCall
	if err := json.Unmarshal(raw, &call); err != nil || strings.TrimSpace(call.ToolCallID) == "" {
		return rawContentEvents(raw)
	}
	payload := toolPayload(call)
	if _, ok := payload["name"]; !ok {
		// A new step needs a name to be drawn at all. A later update that still
		// does not name it leaves this one in place.
		payload["name"] = "tool"
		payload["summary"] = "tool"
	}
	if len(call.Content) == 0 {
		return []adapter.Event{{Type: "tool_use", Payload: mustMarshal(payload)}}
	}
	// An agent may send the call and its output in one update. The console
	// merges by tool_use_id, so both events are emitted in order.
	events := []adapter.Event{{Type: "tool_use", Payload: mustMarshal(payload)}}
	if output := toolOutput(call.Content); output != "" {
		result := map[string]any{
			"tool_use_id": call.ToolCallID,
			"ok":          call.Status != toolStatusFailed,
			"output":      output,
		}
		addResultName(result, call)
		addParent(result, call.Meta)
		events = append(events, adapter.Event{Type: "tool_result", Payload: mustMarshal(result)})
	}
	return events
}

func toolCallUpdateEvents(raw json.RawMessage) []adapter.Event {
	var update toolCall
	if err := json.Unmarshal(raw, &update); err != nil || strings.TrimSpace(update.ToolCallID) == "" {
		return rawContentEvents(raw)
	}
	output := toolOutput(update.Content)
	if update.Status == toolStatusCompleted || update.Status == toolStatusFailed {
		result := map[string]any{
			"tool_use_id": update.ToolCallID,
			"ok":          update.Status != toolStatusFailed,
			"output":      firstNonEmpty(output, rawString(update.RawOutput)),
		}
		addResultName(result, update)
		addParent(result, update.Meta)
		return []adapter.Event{{Type: "tool_result", Payload: mustMarshal(result)}}
	}
	payload := toolPayload(update)
	if update.Status == toolStatusPending || update.Status == toolStatusInProgress {
		payload["status"] = update.Status
	}
	return []adapter.Event{{Type: "tool_use", Payload: mustMarshal(payload)}}
}

func toolPayload(call toolCall) map[string]any {
	payload := map[string]any{"tool_use_id": call.ToolCallID}
	if name := toolNameOf(call); name != "" {
		payload["name"] = name
		summary := strings.TrimSpace(call.Title)
		if summary == "" {
			summary = name
		}
		payload["summary"] = summary
	}
	if len(call.RawInput) > 0 && string(call.RawInput) != "null" {
		payload["input"] = call.RawInput
	}
	for _, location := range call.Locations {
		if strings.TrimSpace(location.Path) != "" {
			payload["path"] = location.Path
			break
		}
	}
	addParent(payload, call.Meta)
	return payload
}

// addParent records which tool call spawned this one, when the agent said.
func addParent(payload map[string]any, meta json.RawMessage) {
	if parent := parentToolUseID(meta); parent != "" {
		payload["parent_tool_use_id"] = parent
		payload["sidechain"] = true
	}
}

func addResultName(payload map[string]any, call toolCall) {
	if name := toolNameOf(call); name != "" {
		payload["name"] = name
	}
}

func toolNameOf(call toolCall) string {
	if name := claudeMetaOf(call.Meta).ToolName; name != "" {
		return name
	}
	if title := strings.TrimSpace(call.Title); title != "" {
		return title
	}
	return strings.TrimSpace(call.Kind)
}

// toolName is what to call a tool when a row needs a name at all.
func toolName(call toolCall) string {
	if name := toolNameOf(call); name != "" {
		return name
	}
	return "tool"
}

// toolOutput renders what a tool produced as text.
func toolOutput(content []toolContent) string {
	var parts []string
	for _, item := range content {
		switch item.Type {
		case "content":
			if item.Content.Type == "text" && item.Content.Text != "" {
				parts = append(parts, item.Content.Text)
			}
		case "diff":
			parts = append(parts, diffSummary(item))
		}
	}
	return truncateText(strings.Join(parts, "\n"), maxToolOutputBytes)
}

func diffSummary(item toolContent) string {
	var b strings.Builder
	b.WriteString("--- ")
	b.WriteString(item.Path)
	b.WriteString("\n")
	if item.OldText != nil {
		b.WriteString(strings.TrimRight(*item.OldText, "\n"))
		b.WriteString("\n")
	}
	b.WriteString("+++ ")
	b.WriteString(item.Path)
	b.WriteString("\n")
	b.WriteString(strings.TrimRight(item.NewText, "\n"))
	return b.String()
}

func planEvents(raw json.RawMessage) []adapter.Event {
	var plan planUpdate
	if err := json.Unmarshal(raw, &plan); err != nil {
		return nil
	}
	entries := make([]map[string]any, 0, len(plan.Entries))
	for _, entry := range plan.Entries {
		entries = append(entries, map[string]any{
			"content":  entry.Content,
			"status":   entry.Status,
			"priority": entry.Priority,
		})
	}
	return []adapter.Event{{Type: "plan", Payload: mustMarshal(map[string]any{
		"entries":  entries,
		"replaces": true,
	})}}
}

func usageEvents(raw json.RawMessage) []adapter.Event {
	var usage usageUpdate
	if err := json.Unmarshal(raw, &usage); err != nil {
		return nil
	}
	return []adapter.Event{{Type: "notice", Payload: mustMarshal(usageNotice(usage))}}
}

// usageNotice is that status line: the occupancy, and the session's cost in the
// currency the agent named it in.
func usageNotice(usage usageUpdate) map[string]any {
	message := fmt.Sprintf("%d of %d", usage.Used, usage.Size)
	payload := map[string]any{
		"severity":     "info",
		"title":        "context used",
		"message":      message,
		"kind":         updateUsage,
		"context_used": usage.Used,
		"context_size": usage.Size,
	}
	if usage.Cost != nil {
		payload["message"] = fmt.Sprintf("%s · %g %s this session", message, usage.Cost.Amount,
			strings.ToUpper(strings.TrimSpace(usage.Cost.Currency)))
		payload["cost_amount"] = usage.Cost.Amount
		payload["cost_currency"] = usage.Cost.Currency
		// Named so nothing downstream can read the number as this turn's bill.
		payload["cost_scope"] = "session"
	}
	return payload
}

func reportedUsageNotice(usage *promptUsage) map[string]any {
	if !usageReportsNumbers(usage) {
		return nil
	}
	detail := fmt.Sprintf("%d in / %d out", usage.InputTokens, usage.OutputTokens)
	if n := valueOrZero(usage.ThoughtTokens); n > 0 {
		detail += fmt.Sprintf(" / %d reasoning", n)
	}
	if n := valueOrZero(usage.CachedReadTokens); n > 0 {
		detail += fmt.Sprintf(" / %d cached read", n)
	}
	if n := valueOrZero(usage.CachedWriteTokens); n > 0 {
		detail += fmt.Sprintf(" / %d cached write", n)
	}
	if n := usage.TotalTokens; n > 0 {
		detail += fmt.Sprintf(" / %d total", n)
	}
	payload := map[string]any{
		"severity": "info",
		"title":    "usage reported",
		"kind":     updateUsage,
		"message": fmt.Sprintf("%s, as the agent reported it: ACP does not define whether that "+
			"covers this turn or the whole session, so Kin records nothing", detail),
		"reported_input_tokens":  usage.InputTokens,
		"reported_output_tokens": usage.OutputTokens,
	}
	if usage.TotalTokens != 0 {
		payload["reported_total_tokens"] = usage.TotalTokens
	}
	if usage.CachedReadTokens != nil {
		payload["reported_cache_read_tokens"] = *usage.CachedReadTokens
	}
	if usage.CachedWriteTokens != nil {
		payload["reported_cache_write_tokens"] = *usage.CachedWriteTokens
	}
	if usage.ThoughtTokens != nil {
		payload["reported_reasoning_tokens"] = *usage.ThoughtTokens
	}
	return payload
}

func usageReportsNumbers(usage *promptUsage) bool {
	if usage == nil {
		return false
	}
	return usage.InputTokens != 0 || usage.OutputTokens != 0 || usage.TotalTokens != 0 ||
		valueOrZero(usage.ThoughtTokens) != 0 || valueOrZero(usage.CachedReadTokens) != 0 ||
		valueOrZero(usage.CachedWriteTokens) != 0
}

func valueOrZero(v *int) int {
	if v == nil {
		return 0
	}
	return *v
}

func sessionInfoEvents(raw json.RawMessage) []adapter.Event {
	var info struct {
		Title     string `json:"title"`
		UpdatedAt string `json:"updatedAt"`
	}
	if err := json.Unmarshal(raw, &info); err != nil || strings.TrimSpace(info.Title) == "" {
		return nil
	}
	return []adapter.Event{{Type: "notice", Payload: mustMarshal(map[string]any{
		"severity": "info",
		"kind":     updateSessionInfo,
		"message":  info.Title,
	})}}
}

func currentModeEvents(raw json.RawMessage) []adapter.Event {
	var update struct {
		CurrentModeID string `json:"currentModeId"`
	}
	if err := json.Unmarshal(raw, &update); err != nil || strings.TrimSpace(update.CurrentModeID) == "" {
		return noticeEvents(raw, "mode changed", "")
	}
	mode := strings.TrimSpace(update.CurrentModeID)
	return []adapter.Event{{Type: "notice", Payload: mustMarshal(map[string]any{
		"severity": "info",
		"title":    "mode changed",
		"message":  mode,
		"kind":     updateCurrentMode,
		"mode":     mode,
	})}}
}

func configOptionEvents(raw json.RawMessage) []adapter.Event {
	var update struct {
		ConfigOptions []sessionConfigItem `json:"configOptions"`
	}
	if err := json.Unmarshal(raw, &update); err != nil || len(update.ConfigOptions) == 0 {
		return noticeEvents(raw, "settings changed", "")
	}
	parts := make([]string, 0, len(update.ConfigOptions))
	values := make(map[string]string, len(update.ConfigOptions))
	for _, item := range update.ConfigOptions {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			continue
		}
		label := firstNonEmpty(strings.TrimSpace(item.Name), id)
		parts = append(parts, label+"="+item.CurrentValue)
		values[id] = item.CurrentValue
	}
	if len(parts) == 0 {
		return noticeEvents(raw, "settings changed", "")
	}
	return []adapter.Event{{Type: "notice", Payload: mustMarshal(map[string]any{
		"severity": "info",
		"title":    "settings changed",
		"message":  strings.Join(parts, ", "),
		"kind":     updateConfigOption,
		"values":   values,
	})}}
}

// compactionUpdate is the protocol's state machine for one compaction.
type compactionUpdate struct {
	CompactionID string         `json:"compactionId"`
	Status       string         `json:"status"`
	Summary      []contentBlock `json:"summary"`
}

func compactionEvents(raw json.RawMessage) []adapter.Event {
	var update compactionUpdate
	if err := json.Unmarshal(raw, &update); err != nil {
		return nil
	}
	severity := "info"
	if update.Status == toolStatusFailed {
		severity = "error"
	}
	payload := map[string]any{
		"severity": severity,
		"title":    "context compacted",
		"message":  truncateText(contentText(update.Summary), maxNoticeTextBytes),
		"code":     compactionCode,
		"status":   update.Status,
	}
	if id := strings.TrimSpace(update.CompactionID); id != "" {
		payload["compaction_id"] = id
	}
	return []adapter.Event{{Type: "notice", Payload: mustMarshal(payload)}}
}

func contentText(blocks []contentBlock) string {
	var text strings.Builder
	for _, block := range blocks {
		if block.Type == "text" {
			text.WriteString(block.Text)
		}
	}
	return text.String()
}

// noticeEvents records a status line the agent sent.
func noticeEvents(raw json.RawMessage, fallbackTitle, fallbackMessage string) []adapter.Event {
	var notice struct {
		Severity    string `json:"severity"`
		Title       string `json:"title"`
		Description string `json:"description"`
		Message     string `json:"message"`
		Text        string `json:"text"`
	}
	if err := json.Unmarshal(raw, &notice); err != nil {
		return nil
	}
	title := firstNonEmpty(notice.Title, fallbackTitle)
	message := firstNonEmpty(notice.Description, notice.Message, notice.Text, fallbackMessage)
	if title == "" && message == "" {
		return nil
	}
	return []adapter.Event{{Type: "notice", Payload: mustMarshal(map[string]any{
		"severity": firstNonEmpty(notice.Severity, "info"),
		"title":    title,
		"message":  truncateText(message, maxNoticeTextBytes),
	})}}
}

// rawString renders a raw JSON value as text, for output an agent sent as a
// string and for anything else as its JSON form.
func rawString(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return s
	}
	return string(raw)
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func truncateText(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	cut := value[:limit]
	for len(cut) > 0 {
		r, size := utf8.DecodeLastRuneInString(cut)
		if r != utf8.RuneError || size > 1 {
			break
		}
		cut = cut[:len(cut)-1]
	}
	return cut + "…"
}
