package acp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/approvalbridge"
)

var (
	optAllowOnce   = permissionItem{OptionID: "allow-once", Name: "Allow", Kind: permissionKindAllowOne}
	optAllowAlways = permissionItem{OptionID: "allow-always", Name: "Always", Kind: permissionKindAllowAll}
	optRejectOnce  = permissionItem{OptionID: "reject-once", Name: "Reject", Kind: permissionKindReject1}
)

const writeToolCall = `{"toolCallId":"call-1","title":"Write file","kind":"edit","status":"pending","rawInput":{"path":"/tmp/x","content":"hi"}}`

func question(options ...permissionItem) permissionRequest {
	return permissionRequest{SessionID: "sess-1", ToolCall: json.RawMessage(writeToolCall), Options: options}
}

type fakeInbox struct {
	decision string
	created  int
	body     map[string]any
	server   *httptest.Server
}

func newFakeInbox(t *testing.T, decision string) *fakeInbox {
	t.Helper()
	inbox := &fakeInbox{decision: decision}
	inbox.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/internal/approvals":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("approval body: %v", err)
			}
			inbox.created++
			inbox.body = body
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "approval-1"})
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/wait"):
			if inbox.decision == "" {
				<-r.Context().Done()
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"decision": inbox.decision})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(inbox.server.Close)
	return inbox
}

func payloadOf(t *testing.T, event adapter.Event) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(event.Payload, &out); err != nil {
		t.Fatalf("event %s payload invalid JSON: %v (%s)", event.Type, err, event.Payload)
	}
	return out
}

func eventTypesOf(events []adapter.Event) []string {
	types := make([]string, 0, len(events))
	for _, e := range events {
		types = append(types, e.Type)
	}
	return types
}

func findEvent(t *testing.T, events []adapter.Event, typ string) adapter.Event {
	t.Helper()
	for _, e := range events {
		if e.Type == typ {
			return e
		}
	}
	t.Fatalf("no %s event in %v", typ, eventTypesOf(events))
	return adapter.Event{}
}

func noticeTitle(t *testing.T, e adapter.Event) string {
	t.Helper()
	title, _ := payloadOf(t, e)["title"].(string)
	return title
}

type loggedMessage struct {
	raw    string
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type acpLog struct{ path string }

func (l *acpLog) read(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile(l.path)
	if os.IsNotExist(err) {
		return ""
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func (l *acpLog) messages(t *testing.T) []loggedMessage {
	t.Helper()
	var out []loggedMessage
	for _, line := range strings.Split(l.read(t), "\n") {
		if !strings.HasPrefix(line, "{") {
			continue
		}
		m := loggedMessage{raw: line}
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("non-JSON log line: %s", line)
		}
		out = append(out, m)
	}
	return out
}

func (l *acpLog) inbound(t *testing.T, method string) (out []loggedMessage) {
	t.Helper()
	for _, m := range l.messages(t) {
		if m.Method == method {
			out = append(out, m)
		}
	}
	return out
}

func (l *acpLog) methods(t *testing.T) (out []string) {
	t.Helper()
	for _, m := range l.messages(t) {
		if m.Method != "" {
			out = append(out, m.Method)
		}
	}
	return out
}

func (l *acpLog) replyTo(t *testing.T, id string) string {
	t.Helper()
	for _, m := range l.messages(t) {
		if m.Method == "" && string(m.ID) == `"`+id+`"` {
			return m.raw
		}
	}
	t.Fatalf("no reply to %s; log:\n%s", id, l.read(t))
	return ""
}

func (l *acpLog) waitFor(t *testing.T, needle string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if strings.Contains(l.read(t), needle) {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %q; log:\n%s", needle, l.read(t))
}

type harness struct {
	adapter *Adapter
	log     *acpLog
}

func newAgent(t *testing.T, mode string, configure func(*Adapter)) *harness {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell script fake agent")
	}
	log := &acpLog{path: filepath.Join(t.TempDir(), "acp.log")}
	bin := filepath.Join(filepath.Dir(log.path), "fake-acp")
	if err := os.WriteFile(bin, []byte(fakeACPScript), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ACP_FAKE_MODE", mode)
	t.Setenv("ACP_FAKE_LOG", log.path)
	ad := &Adapter{Binary: bin, Version: "test"}
	if configure != nil {
		configure(ad)
	}
	return &harness{adapter: ad, log: log}
}

func (h *harness) start(t *testing.T, spec adapter.TaskSpec) adapter.RunHandle {
	t.Helper()
	if spec.ID == "" {
		spec.ID = "task-1"
	}
	if spec.Agent == "" {
		spec.Agent = "acp"
	}
	if spec.Cwd == "" {
		spec.Cwd = t.TempDir()
	}
	if spec.Prompt == "" {
		spec.Prompt = "do the work"
	}
	handle, err := h.adapter.Start(context.Background(), spec)
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	return handle
}

func (h *harness) run(t *testing.T, spec adapter.TaskSpec) []adapter.Event {
	t.Helper()
	return collectEvents(t, h.start(t, spec))
}

func collectEvents(t *testing.T, handle adapter.RunHandle) []adapter.Event {
	t.Helper()
	var events []adapter.Event
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	for {
		select {
		case e, ok := <-handle.Events():
			if !ok {
				return events
			}
			events = append(events, e)
		case <-timer.C:
			t.Fatalf("timed out waiting for events: %v", eventTypesOf(events))
		}
	}
}

func applyInbox(inbox *fakeInbox) func(*Adapter) {
	return func(ad *Adapter) {
		ad.DaemonURL = inbox.server.URL
		ad.Token = "token-1"
		ad.HTTPClient = inbox.server.Client()
	}
}

func bridgeFor(inbox *fakeInbox) *approvalBridge {
	spec := adapter.TaskSpec{
		ID: "task-1", Agent: "acp", Prompt: "write a file",
		Execution: adapter.ExecutionRef{ID: "exec-1", Agent: "acp", Step: 2, Model: "fast"},
	}
	client := &approvalbridge.Client{}
	if inbox != nil {
		client.DaemonURL = inbox.server.URL
		client.Token = "token-1"
		client.HTTPClient = inbox.server.Client()
	}
	return newApprovalBridge(client, spec)
}

const fakeACPScript = `#!/bin/sh
log="$ACP_FAKE_LOG"
mode="$ACP_FAKE_MODE"
printf 'ARGS:%s\n' "$*" >> "$log"
recv() { IFS= read -r req || return 1; printf '%s\n' "$req" >> "$log"; }
id_of() { printf '%s\n' "$1" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p'; }
method_of() { printf '%s\n' "$1" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p'; }
reply() { printf '{"jsonrpc":"2.0","id":"%s","result":%s}\n' "$1" "$2"; }
emit_upd() { printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":%s}}\n' "$1" "$2"; }
perm_req() { printf '{"jsonrpc":"2.0","id":"perm-1","method":"session/request_permission","params":{"sessionId":"sess-1","toolCall":{"toolCallId":"call-1","title":"Write file","kind":"edit","status":"pending","rawInput":{"path":"/tmp/x"}},"options":[%s]}}\n' "$1"; }

recv || exit 2
case "$req" in
  *'"version":""'*) bad=1 ;;
  *'"clientInfo"'*'"version":"'*) bad=0 ;;
  *) bad=1 ;;
esac
if [ "$bad" = 1 ]; then
  printf '{"jsonrpc":"2.0","id":"%s","error":{"code":-32602,"message":"Invalid params"}}\n' "$(id_of "$req")"
  exit 4
fi
case "$mode" in
  speak_v2) reply "$(id_of "$req")" '{"protocolVersion":2,"agentCapabilities":{"loadSession":false}}' ;;
  no_load)  reply "$(id_of "$req")" '{"protocolVersion":1,"agentCapabilities":{"loadSession":false}}' ;;
  *)        reply "$(id_of "$req")" '{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}' ;;
esac

recv || exit 3
session='{"sessionId":"sess-1","configOptions":[{"id":"model","category":"model","currentValue":"fast","options":[{"value":"fast","name":"Fast"},{"value":"slow","name":"Slow"}]}],"modes":{"currentModeId":"default","availableModes":[{"id":"default","name":"Default"},{"id":"acceptEdits","name":"Accept Edits"},{"id":"bypassPermissions","name":"Bypass Permissions"}]}}'
case "$mode" in
  config_mode)   session='{"sessionId":"sess-1","configOptions":[{"id":"autonomy_level","category":"mode","currentValue":"auto-high","options":[{"value":"normal","name":"Auto (Off)"},{"value":"auto-high","name":"Auto (High)"}]}]}' ;;
  no_modes)      session='{"sessionId":"sess-1","configOptions":[{"id":"model","category":"model","currentValue":"fast","options":[{"value":"fast","name":"Fast"}]}]}' ;;
  renamed_modes) session='{"sessionId":"sess-1","configOptions":[{"id":"model","category":"model","currentValue":"fast","options":[{"value":"fast","name":"Fast"}]}],"modes":{"currentModeId":"auto-high","availableModes":[{"id":"manual","name":"Manual"},{"id":"auto-high","name":"Auto (High)"}]}}' ;;
esac
if [ "$(method_of "$req")" = session/load ]; then
  session='{"sessionId":"sess-loaded","configOptions":[{"id":"model","category":"model","currentValue":"fast","options":[{"value":"fast","name":"Fast"},{"value":"slow","name":"Slow"}]}]}'
  if [ "$mode" = load_replay ]; then
    emit_upd sess-loaded '{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"earlier question"}}'
    emit_upd sess-loaded '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"earlier answer"}}'
  fi
fi
if [ "$mode" = slow_session ]; then
  printf 'NEW\n' >> "$log"
  trap '' TERM
  sleep 0.5
fi
reply "$(id_of "$req")" "$session"

cmd=""
while recv; do
  case "$(method_of "$req")" in
    session/set_mode)
      if [ "$mode" = reject_set_mode ]; then
        printf '{"jsonrpc":"2.0","id":"%s","error":{"code":-32601,"message":"mode not supported"}}\n' "$(id_of "$req")"
      else reply "$(id_of "$req")" '{}'; fi ;;
    session/set_config_option) reply "$(id_of "$req")" '{}' ;;
    session/prompt) cmd=prompt; break ;;
    *) exit 4 ;;
  esac
done
[ "$cmd" = prompt ] || exit 0
pid="$(id_of "$req")"

case "$mode" in
  updates)
    emit_upd sess-1 '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"working on it"},"messageId":"m1"}'
    emit_upd sess-1 '{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"considering"}}'
    emit_upd sess-1 '{"sessionUpdate":"tool_call","toolCallId":"tool-1","title":"Read file","kind":"read","status":"pending","rawInput":{"path":"/tmp/x"},"locations":[{"path":"/tmp/x"}]}'
    emit_upd sess-1 '{"sessionUpdate":"tool_call_update","toolCallId":"tool-1","status":"completed","content":[{"type":"content","content":{"type":"text","text":"file body"}}]}'
    emit_upd sess-1 '{"sessionUpdate":"plan","entries":[{"content":"step one","status":"pending","priority":"high"}]}'
    emit_upd sess-1 '{"sessionUpdate":"usage_update","used":120,"size":1000}'
    emit_upd sess-1 '{"sessionUpdate":"available_commands_update","availableCommands":[]}'
    emit_upd sess-1 '{"sessionUpdate":"session_info_update","title":"named by the agent"}'
    emit_upd sess-1 '{"sessionUpdate":"a_kind_from_a_newer_agent","value":1}'
    printf 'this line is not JSON at all\n'
    reply "$pid" '{"stopReason":"end_turn","usage":{"inputTokens":11,"outputTokens":5,"totalTokens":18,"cachedReadTokens":2,"thoughtTokens":1}}'
    ;;
  permission|permission_no_allow)
    opts='{"optionId":"allow-once","name":"Allow","kind":"allow_once"},{"optionId":"allow-always","name":"Always","kind":"allow_always"},{"optionId":"reject-once","name":"Reject","kind":"reject_once"}'
    [ "$mode" = permission_no_allow ] && opts='{"optionId":"reject-once","name":"Reject","kind":"reject_once"}'
    perm_req "$opts"
    recv || exit 6
    case "$req" in
      *'"optionId":"allow-once"'*) stop=end_turn ;;
      *'"optionId":"reject-once"'*) stop=refusal ;;
      *) stop=cancelled ;;
    esac
    emit_upd sess-1 "{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"answer was $stop\"}}"
    reply "$pid" "{\"stopReason\":\"$stop\"}"
    ;;
  cancel)
    printf 'READY\n' >> "$log"
    perm_req '{"optionId":"allow-once","name":"Allow","kind":"allow_once"},{"optionId":"reject-once","name":"Reject","kind":"reject_once"}'
    trap 'printf "TERM\n" >> "$log"; exit 0' TERM
    while recv; do :; done
    while :; do sleep 1; done
    ;;
  die_mid_turn) exit 7 ;;
  stops_cancelled)
    emit_upd sess-1 '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"starting"}}'
    reply "$pid" '{"stopReason":"cancelled"}'
    ;;
  subagent)
    emit_upd sess-1 '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"looking into it"},"_meta":{"claudeCode":{"parentToolUseId":"tool-parent"}}}'
    emit_upd sess-1 '{"sessionUpdate":"tool_call","toolCallId":"tool-child","title":"Read file","kind":"read","status":"pending","_meta":{"claudeCode":{"parentToolUseId":"tool-parent"}}}'
    reply "$pid" '{"stopReason":"end_turn"}'
    ;;
  *) reply "$pid" '{"stopReason":"end_turn"}' ;;
esac
`
