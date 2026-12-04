package acp

import (
	"encoding/json"
	"fmt"
	"strings"
)

const (
	jsonRPCVersion = "2.0"
	// protocolVersion is the v1 stable version. v2 is a draft and is
	// deliberately not negotiated (see the design doc §7.1).
	protocolVersion = 1
	// clientName is what the agent sees in its logs as the thing driving it.
	clientName = "kin"
)

// Agent-facing methods (client → agent).
const (
	methodInitialize       = "initialize"
	methodSessionNew       = "session/new"
	methodSessionLoad      = "session/load"
	methodSessionPrompt    = "session/prompt"
	methodSessionCancel    = "session/cancel" // notification, no response
	methodSessionSetMode   = "session/set_mode"
	methodSetConfigOption  = "session/set_config_option"
	methodSessionUpdate    = "session/update" // notification, agent → client
	methodRequestPerm      = "session/request_permission"
	methodMethodNotFound   = -32601
	methodInvalidParams    = -32602
	methodInternalError    = -32603
	configCategoryModel    = "model"
	configCategoryMode     = "mode"
	permissionKindAllowOne = "allow_once"
	permissionKindAllowAll = "allow_always"
	permissionKindReject1  = "reject_once"
	permissionKindRejectAl = "reject_always"
)

type envelope struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *rpcError) Error() string {
	return fmt.Sprintf("%d: %s", e.Code, e.Message)
}

func (e envelope) idString() string {
	if len(e.ID) == 0 {
		return ""
	}
	var s string
	if err := json.Unmarshal(e.ID, &s); err == nil {
		return s
	}
	return string(e.ID)
}

func (e envelope) isRequest() bool { return e.Method != "" && len(e.ID) > 0 }

type initializeParams struct {
	ProtocolVersion    int                `json:"protocolVersion"`
	ClientCapabilities clientCapabilities `json:"clientCapabilities"`
	ClientInfo         implementation     `json:"clientInfo"`
}

type clientCapabilities struct {
	Session sessionCapabilities `json:"session"`
}

// sessionCapabilities declares the session-scoped updates Kin understands.
type sessionCapabilities struct {
	// Compaction is whether the agent may report a context compaction.
	Compaction bool `json:"compaction"`
}

type implementation struct {
	Name string `json:"name"`
	// Version is required by the protocol and enforced by some agents: the claude adapter answers a versionless `initialize` with -32602.
	Version string `json:"version"`
}

const clientVersionFallback = "0.0.0-dev"

// initializeResult is the agent's half of the handshake.
type initializeResult struct {
	ProtocolVersion   int               `json:"protocolVersion"`
	AgentCapabilities agentCapabilities `json:"agentCapabilities"`
	AgentInfo         *implementation   `json:"agentInfo,omitempty"`
}

type agentCapabilities struct {
	// LoadSession is whether `session/load` is supported.
	LoadSession bool `json:"loadSession"`
}

type newSessionParams struct {
	Cwd        string `json:"cwd"`
	McpServers []any  `json:"mcpServers"`
}

type loadSessionParams struct {
	SessionID  string `json:"sessionId"`
	Cwd        string `json:"cwd"`
	McpServers []any  `json:"mcpServers"`
}

type sessionResult struct {
	SessionID     string              `json:"sessionId"`
	ConfigOptions []sessionConfigItem `json:"configOptions"`
	Modes         *sessionModes       `json:"modes"`
}

// sessionModes is the session's permission-mode selector.
type sessionModes struct {
	CurrentModeID  string        `json:"currentModeId"`
	AvailableModes []sessionMode `json:"availableModes"`
}

type sessionMode struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

// modeOffered reports whether the agent listed this mode id.
func (s sessionResult) modeOffered(id string) bool {
	if s.Modes == nil {
		return false
	}
	for _, mode := range s.Modes.AvailableModes {
		if mode.ID == id {
			return true
		}
	}
	return false
}

// modeIDs lists the offered mode ids, for a notice that has to say what the
// agent would accept instead of the mode Kin could not find.
func (s sessionResult) modeIDs() []string {
	if s.Modes == nil {
		return nil
	}
	out := make([]string, 0, len(s.Modes.AvailableModes))
	for _, mode := range s.Modes.AvailableModes {
		out = append(out, mode.ID)
	}
	return out
}

// hasModeLadder reports whether the agent published a `modes` ladder.
func (s sessionResult) hasModeLadder() bool {
	return s.Modes != nil && len(s.Modes.AvailableModes) > 0
}

func (s sessionResult) publishesModes() bool {
	return s.hasModeLadder() || s.modeConfigID() != ""
}

// modeChoicesText names the rungs the agent offered, in whichever shape it
// published them, including the case where it listed none.
func (s sessionResult) modeChoicesText() string {
	if ids := s.modeIDs(); len(ids) > 0 {
		return strings.Join(ids, ", ")
	}
	if id := s.modeConfigID(); id != "" {
		if item, ok := s.configItem(id); ok {
			values := make([]string, 0, len(item.SelectOptions))
			for _, option := range item.SelectOptions {
				values = append(values, option.Value)
			}
			if len(values) > 0 {
				return strings.Join(values, ", ")
			}
		}
	}
	return "none listed"
}

// modeConfigID returns the id of a config option that selects the mode, for an
// agent that exposes its ladder through configOptions instead of `modes`.
func (s sessionResult) modeConfigID() string {
	for _, item := range s.ConfigOptions {
		if strings.EqualFold(strings.TrimSpace(item.Category), configCategoryMode) {
			return strings.TrimSpace(item.ID)
		}
	}
	return ""
}

// configItem returns the config option with that id.
func (s sessionResult) configItem(id string) (sessionConfigItem, bool) {
	for _, item := range s.ConfigOptions {
		if item.ID == id {
			return item, true
		}
	}
	return sessionConfigItem{}, false
}

// configOffers reports whether the config option with that id lists the value.
func (s sessionResult) configOffers(id, value string) bool {
	if strings.TrimSpace(id) == "" || strings.TrimSpace(value) == "" {
		return false
	}
	for _, item := range s.ConfigOptions {
		if item.ID != id {
			continue
		}
		for _, option := range item.SelectOptions {
			if option.Value == value {
				return true
			}
		}
	}
	return false
}

// sessionConfigItem is one entry of `configOptions`. Only the fields Kin acts
// on are decoded: the id to send back, and whether this is the model selector.
type sessionConfigItem struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Category      string `json:"category"`
	Type          string `json:"type"`
	CurrentValue  string `json:"currentValue"`
	Description   string `json:"description"`
	SelectOptions []struct {
		Value       string `json:"value"`
		Name        string `json:"name"`
		Description string `json:"description"`
	} `json:"options"`
}

// modelConfigID returns the id of the model selector, if the agent offered one.
func (s sessionResult) modelConfigID() string {
	for _, item := range s.ConfigOptions {
		if strings.EqualFold(strings.TrimSpace(item.Category), configCategoryModel) {
			return strings.TrimSpace(item.ID)
		}
	}
	return ""
}

func (s sessionResult) modelOffered(model string) bool {
	for _, item := range s.ConfigOptions {
		if !strings.EqualFold(strings.TrimSpace(item.Category), configCategoryModel) {
			continue
		}
		for _, option := range item.SelectOptions {
			if option.Value == model {
				return true
			}
		}
	}
	return false
}

type setConfigOptionParams struct {
	SessionID string `json:"sessionId"`
	ConfigID  string `json:"configId"`
	Value     string `json:"value"`
}

type setModeParams struct {
	SessionID string `json:"sessionId"`
	ModeID    string `json:"modeId"`
}

type promptParams struct {
	SessionID string           `json:"sessionId"`
	Prompt    []map[string]any `json:"prompt"`
}

type promptResult struct {
	StopReason string       `json:"stopReason"`
	Usage      *promptUsage `json:"usage,omitempty"`
}

type promptUsage struct {
	InputTokens       int  `json:"inputTokens"`
	OutputTokens      int  `json:"outputTokens"`
	TotalTokens       int  `json:"totalTokens"`
	ThoughtTokens     *int `json:"thoughtTokens"`
	CachedReadTokens  *int `json:"cachedReadTokens"`
	CachedWriteTokens *int `json:"cachedWriteTokens"`
}

const (
	stopEndTurn    = "end_turn"
	stopRefusal    = "refusal"
	stopCancelled  = "cancelled"
	sessionUpdateK = "sessionUpdate"
)

// sessionNotification is the params of one `session/update`.
type sessionNotification struct {
	SessionID string          `json:"sessionId"`
	Update    json.RawMessage `json:"update"`
}

// permissionRequest is the params of one `session/request_permission`.
type permissionRequest struct {
	SessionID string           `json:"sessionId"`
	ToolCall  json.RawMessage  `json:"toolCall"`
	Options   []permissionItem `json:"options"`
}

type permissionItem struct {
	OptionID string `json:"optionId"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
}

type permissionResponse struct {
	Outcome permissionOutcome `json:"outcome"`
}

type permissionOutcome struct {
	Outcome  string `json:"outcome"`
	OptionID string `json:"optionId,omitempty"`
}

func cancelledOutcome() permissionResponse {
	return permissionResponse{Outcome: permissionOutcome{Outcome: "cancelled"}}
}

func selectedOutcome(options []permissionItem, kind string) (permissionResponse, bool) {
	if optionID := optionOfKind(options, kind); optionID != "" {
		return permissionResponse{Outcome: permissionOutcome{Outcome: "selected", OptionID: optionID}}, true
	}
	return cancelledOutcome(), false
}

func optionOfKind(options []permissionItem, kind string) string {
	for _, option := range options {
		if option.Kind == kind && strings.TrimSpace(option.OptionID) != "" {
			return option.OptionID
		}
	}
	return ""
}

func hasAllowOption(options []permissionItem) bool {
	return optionOfKind(options, permissionKindAllowOne) != "" ||
		optionOfKind(options, permissionKindAllowAll) != ""
}

func requestEnvelope(id, method string, params any) envelope {
	return envelope{JSONRPC: jsonRPCVersion, ID: mustMarshal(id), Method: method, Params: mustMarshal(params)}
}

func notificationEnvelope(method string, params any) envelope {
	return envelope{JSONRPC: jsonRPCVersion, Method: method, Params: mustMarshal(params)}
}

func responseEnvelope(id json.RawMessage, result any) envelope {
	return envelope{JSONRPC: jsonRPCVersion, ID: id, Result: mustMarshal(result)}
}

func errorEnvelope(id json.RawMessage, code int, message string) envelope {
	return envelope{JSONRPC: jsonRPCVersion, ID: id, Error: &rpcError{Code: code, Message: message}}
}

func mustMarshal(v any) json.RawMessage {
	data, err := json.Marshal(v)
	if err != nil {
		return json.RawMessage(`null`)
	}
	return data
}
