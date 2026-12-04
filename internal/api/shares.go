package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"html/template"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/renderer"
	gmhtml "github.com/yuin/goldmark/renderer/html"
	"github.com/yuin/goldmark/util"
)

const (
	shareMessageLimit = 800
	shareEventLimit   = 2000
	shareMessageBytes = 12 * 1024
	shareTotalBytes   = 512 * 1024
	shareRenderBytes  = 16 * shareMessageBytes
)

type shareVisibility struct {
	User *bool `json:"user"`
	Task *bool `json:"task"`
}

// shareMessage is one line of a shared transcript.
type shareMessage struct {
	Role string `json:"role"`
	Text string `json:"text"`
	TS   int64  `json:"ts,omitempty"`
	// Speaker names who answered, when it was not the task's own agent — a worker in a team session.
	Speaker string `json:"speaker,omitempty"`
	// HTML is Text rendered for the page, filled by the page handler only — the JSON endpoint publishes the source a caller can render however it likes.
	HTML template.HTML `json:"-"`
}

// shareView is what a link renders: the conversation, and just enough about the
// task to say what it is.
type shareView struct {
	Title     string         `json:"title"`
	Agent     string         `json:"agent"`
	Status    string         `json:"status"`
	CreatedAt int64          `json:"created_at"`
	Messages  []shareMessage `json:"messages"`
	Truncated bool           `json:"truncated,omitempty"`
}

type shareState struct {
	Active    bool  `json:"active"`
	CreatedAt int64 `json:"created_at,omitempty"`
	ExpiresAt int64 `json:"expires_at,omitempty"`
}

func (s *Server) shareTaskExists(w http.ResponseWriter, r *http.Request, id string) bool {
	if _, err := s.Store.GetTask(r.Context(), id); errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return false
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return false
	}
	return true
}

// handleGetSessionShare reports whether this task currently has a live link.
func (s *Server) handleGetSessionShare(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if !s.shareTaskExists(w, r, id) {
		return
	}
	share, ok, err := s.Store.ActiveSessionShare(r.Context(), id, time.Now().UnixMilli())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !ok {
		writeJSON(w, http.StatusOK, shareState{})
		return
	}
	writeJSON(w, http.StatusOK, shareState{
		Active:    true,
		CreatedAt: share.CreatedAt,
		ExpiresAt: share.ExpiresAt,
	})
}

// handleCreateSessionShare mints a link and returns its token exactly once.
func (s *Server) handleCreateSessionShare(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if !s.shareTaskExists(w, r, id) {
		return
	}

	// One live link per task, and replacing it is a single transaction: if the
	// insert fails, the link the owner still has keeps working.
	now := time.Now().UnixMilli()
	token, err := remote.NewSecret()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "generate share token")
		return
	}
	hash := remote.HashToken(token)
	if err := s.Store.ReplaceSessionShare(r.Context(), store.SessionShare{
		ID:        "share-" + hash[:16],
		TaskID:    id,
		TokenHash: hash,
		CreatedAt: now,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"token":      token,
		"created_at": now,
		"expires_at": 0,
	})
}

// handleRevokeSessionShare takes the link back. Revoking when nothing is live is
// not an error: the caller wanted the link gone and it is gone.
func (s *Server) handleRevokeSessionShare(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if !s.shareTaskExists(w, r, id) {
		return
	}
	revoked, err := s.Store.RevokeSessionShares(r.Context(), id, time.Now().UnixMilli())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"revoked": revoked})
}

// resolveShare maps a presented token to its live link.
func (s *Server) resolveShare(ctx context.Context, token string) (store.SessionShare, bool) {
	token = strings.TrimSpace(token)
	if token == "" {
		return store.SessionShare{}, false
	}
	share, ok, err := s.Store.SessionShareByTokenHash(ctx, remote.HashToken(token), time.Now().UnixMilli())
	if err != nil || !ok {
		return store.SessionShare{}, false
	}
	return share, true
}

// buildShareView assembles the transcript a link renders.
func (s *Server) buildShareView(ctx context.Context, taskID string) (shareView, error) {
	task, err := s.Store.GetTask(ctx, taskID)
	if err != nil {
		return shareView{}, err
	}
	events, err := s.Store.ListMessageEvents(ctx, taskID, shareEventLimit+1)
	if err != nil {
		return shareView{}, err
	}
	events, windowCut := shareWindow(events)
	messages, truncated := shareTranscript(events, task.Agent)
	if windowCut {
		// Turns are missing from the front even when the message cap was not
		// reached: a long session streams far more partials than messages.
		truncated = true
	}
	if len(messages) == 0 && strings.TrimSpace(task.Prompt) != "" {
		messages = []shareMessage{{Role: "user", Text: clampShareText(strings.TrimSpace(task.Prompt))}}
	}
	messages, budgetCut := shareBudget(messages)
	if budgetCut {
		truncated = true
	}
	title := strings.TrimSpace(task.Title)
	if title == "" {
		title = firstLine(messages)
	}
	return shareView{
		Title:     title,
		Agent:     task.Agent,
		Status:    task.Status,
		CreatedAt: task.CreatedAt,
		Messages:  messages,
		Truncated: truncated,
	}, nil
}

func shareWindow(events []store.Event) ([]store.Event, bool) {
	if len(events) <= shareEventLimit {
		return events, false
	}
	return events[len(events)-shareEventLimit:], true
}

func shareBudget(messages []shareMessage) ([]shareMessage, bool) {
	total := 0
	keep := len(messages)
	for keep > 0 {
		next := len(messages[keep-1].Text)
		if total+next > shareTotalBytes && keep < len(messages) {
			break
		}
		total += next
		keep--
	}
	if keep == 0 {
		return messages, false
	}
	return messages[keep:], true
}

func shareTranscript(events []store.Event, hostAgent string) ([]shareMessage, bool) {
	out := make([]shareMessage, 0, len(events))
	for _, ev := range events {
		if msg, ok := shareMessageOf(ev, hostAgent); ok {
			out = append(out, msg)
		}
	}
	// Over the cap, the oldest turns go: the tail of a conversation is what a
	// link was shared for, and the caller is told the front is missing.
	if len(out) > shareMessageLimit {
		return out[len(out)-shareMessageLimit:], true
	}
	return out, false
}

// shareMessageOf is one event's contribution to a shared transcript, or nothing
// when the console would not have shown it either.
func shareMessageOf(ev store.Event, hostAgent string) (shareMessage, bool) {
	var p struct {
		Role       string           `json:"role"`
		Speaker    string           `json:"speaker"`
		Agent      string           `json:"agent"`
		Source     string           `json:"source"`
		Partial    bool             `json:"partial"`
		Sidechain  bool             `json:"sidechain"`
		Text       string           `json:"text"`
		Content    json.RawMessage  `json:"content"`
		Visibility *shareVisibility `json:"visibility"`
	}
	if err := json.Unmarshal(ev.Payload, &p); err != nil {
		return shareMessage{}, false
	}
	if p.Partial || p.Sidechain {
		return shareMessage{}, false
	}
	speaker := shareSpeaker(p.Speaker, p.Agent, p.Source, p.Role, hostAgent)
	if !shareUserFacing(p.Source, p.Visibility, speaker, hostAgent) {
		return shareMessage{}, false
	}
	text := shareBlockText(p.Content)
	if text == "" {
		text = strings.TrimSpace(p.Text)
	}
	if text == "" {
		return shareMessage{}, false
	}
	msg := shareMessage{Role: "assistant", Text: clampShareText(text), TS: ev.TS}
	if speaker == "user" {
		msg.Role = "user"
	} else if !isHostSpeaker(speaker, hostAgent) && speaker != "assistant" {
		// A worker's line keeps its own name; the header names the main agent.
		msg.Speaker = speaker
	}
	return msg, true
}

func shareSpeaker(speaker, agent, source, role, hostAgent string) string {
	for _, raw := range []string{speaker, agent} {
		if s := strings.TrimSpace(raw); s != "" {
			return s
		}
	}
	if role == "user" {
		return "user"
	}
	if s := strings.TrimSpace(source); s != "" && !controlSourceLabels[s] {
		return s
	}
	if hostAgent != "" {
		return hostAgent
	}
	return "assistant"
}

func shareUserFacing(source string, visibility *shareVisibility, speaker, hostAgent string) bool {
	switch source {
	case "orchestrator", "delegate":
		return true
	}
	if visibility != nil && (visibility.User != nil || visibility.Task != nil) {
		// A half-written object is read the console's way: a missing `user` is
		// false, so `{"task": true}` alone is task-only.
		return visibility.User != nil && *visibility.User
	}
	if speaker == "user" || isHostSpeaker(speaker, hostAgent) {
		return true
	}
	return speaker == "" || speaker == "assistant"
}

func isHostSpeaker(speaker, hostAgent string) bool {
	return speaker == "kin" || (hostAgent != "" && speaker == hostAgent) || speaker == "orchestrator"
}

// controlSourceLabels are transport labels that must never become a speaker —
// the console's CONTROL_SOURCE_LABELS.
var controlSourceLabels = map[string]bool{
	"follow_up":    true,
	"create":       true,
	"orchestrator": true,
	"delegate":     true,
	"host":         true,
	"user":         true,
	"system":       true,
	"assistant":    true,
}

// clampShareText bounds one line so a session that piped a file through the
// agent cannot make an anonymous page arbitrarily large.
func clampShareText(text string) string {
	if len(text) <= shareMessageBytes {
		return text
	}
	// The ellipsis is part of the bound, not an addition to it: a cap that can
	// be exceeded by three bytes is not a cap.
	const ellipsis = "…"
	limit := shareMessageBytes - len(ellipsis)
	// Runes, not bytes: cutting in the middle of a character would be the one
	// thing this page renders badly.
	var b strings.Builder
	for _, r := range text {
		if b.Len()+utf8.RuneLen(r) > limit {
			break
		}
		b.WriteRune(r)
	}
	return strings.TrimSpace(b.String()) + ellipsis
}

func shareBlockText(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	// `content` is normally a blocks array, but a string is a shape older rows
	// and some adapters use.
	var flat string
	if err := json.Unmarshal(raw, &flat); err == nil {
		return strings.TrimSpace(flat)
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &blocks); err != nil {
		return ""
	}
	var b strings.Builder
	for _, blk := range blocks {
		if blk.Type != "" && blk.Type != "text" {
			continue
		}
		if strings.TrimSpace(blk.Text) == "" {
			continue
		}
		if b.Len() > 0 {
			b.WriteString("\n\n")
		}
		b.WriteString(blk.Text)
	}
	return strings.TrimSpace(b.String())
}

func firstLine(messages []shareMessage) string {
	for _, m := range messages {
		if m.Role != "user" {
			continue
		}
		line := strings.TrimSpace(strings.SplitN(m.Text, "\n", 2)[0])
		if line != "" {
			return truncateRunes(line, 80)
		}
	}
	return ""
}

func truncateRunes(s string, max int) string {
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return strings.TrimSpace(string(runes[:max])) + "…"
}

// handlePublicShareJSON serves the transcript to whoever holds the link.
func (s *Server) handlePublicShareJSON(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	share, ok := s.resolveShare(r.Context(), chi.URLParam(r, "token"))
	if !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	view, err := s.buildShareView(r.Context(), share.TaskID)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "share unavailable")
		return
	}
	writeJSON(w, http.StatusOK, view)
}

// handlePublicSharePage renders the same transcript as a plain page, so the
// link opens in any browser without the console, a login, or JavaScript.
func (s *Server) handlePublicSharePage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	w.Header().Set("Content-Security-Policy",
		"default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	share, ok := s.resolveShare(r.Context(), chi.URLParam(r, "token"))
	var view shareView
	if ok {
		var err error
		view, err = s.buildShareView(r.Context(), share.TaskID)
		if errors.Is(err, store.ErrNotFound) {
			ok = false
		} else if err != nil {
			http.Error(w, "share unavailable", http.StatusInternalServerError)
			return
		}
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	words := shareStringsFor(r.Header.Get("Accept-Language"))
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		_ = sharePageTemplate.Execute(w, sharePageData{S: words, Missing: true})
		return
	}
	for i := range view.Messages {
		view.Messages[i].HTML = shareHTML(view.Messages[i].Text)
	}
	_ = sharePageTemplate.Execute(w, sharePageData{S: words, View: view, When: shareWhen(view.CreatedAt)})
}

var shareMarkdown = goldmark.New(
	goldmark.WithExtensions(extension.GFM, shareRawHTML{}),
	goldmark.WithRendererOptions(gmhtml.WithHardWraps()),
)

type shareRawHTML struct{}

func (shareRawHTML) Extend(m goldmark.Markdown) {
	m.Renderer().AddOptions(renderer.WithNodeRenderers(
		util.Prioritized(shareRawHTML{}, 100),
	))
}

func (shareRawHTML) RegisterFuncs(reg renderer.NodeRendererFuncRegisterer) {
	reg.Register(ast.KindHTMLBlock, shareEscapeRawHTML)
	reg.Register(ast.KindRawHTML, shareEscapeRawHTML)
	reg.Register(ast.KindImage, shareLiteralImage)
}

func shareLiteralImage(w util.BufWriter, source []byte, node ast.Node, entering bool) (ast.WalkStatus, error) {
	if entering {
		n := node.(*ast.Image)
		_, _ = w.WriteString("![")
		_, _ = w.Write(util.EscapeHTML(n.Text(source)))
		_, _ = w.WriteString("](")
		_, _ = w.Write(util.EscapeHTML(n.Destination))
		_, _ = w.WriteString(")")
	}
	return ast.WalkSkipChildren, nil
}

func shareEscapeRawHTML(w util.BufWriter, source []byte, node ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	write := func(b []byte) {
		_, _ = w.WriteString(template.HTMLEscapeString(string(b)))
	}
	switch n := node.(type) {
	case *ast.HTMLBlock:
		for i := 0; i < n.Lines().Len(); i++ {
			seg := n.Lines().At(i)
			write(seg.Value(source))
		}
		if n.HasClosure() {
			seg := n.ClosureLine
			write(seg.Value(source))
		}
	case *ast.RawHTML:
		for i := 0; i < n.Segments.Len(); i++ {
			seg := n.Segments.At(i)
			write(seg.Value(source))
		}
	}
	return ast.WalkContinue, nil
}

func shareHTML(text string) template.HTML {
	var buf bytes.Buffer
	if err := shareMarkdown.Convert([]byte(text), &buf); err != nil ||
		buf.Len() == 0 || buf.Len() > shareRenderBytes {
		return template.HTML(template.HTMLEscapeString(text))
	}
	return template.HTML(buf.String())
}

type shareStrings struct {
	Lang         string
	You          string
	ReadOnly     string
	Truncated    string
	Footer       string
	MissingTitle string
	MissingBody  string
	DocMissing   string
}

var (
	shareStringsEN = shareStrings{
		Lang:         "en",
		You:          "You",
		ReadOnly:     "read-only",
		Truncated:    "This transcript was truncated for sharing.",
		Footer:       "Shared from Kin. Anyone with this link can read this conversation.",
		MissingTitle: "This link is no longer available",
		MissingBody:  "The person who shared it has revoked it, or it has expired.",
		DocMissing:   "Link unavailable",
	}
	shareStringsZH = shareStrings{
		Lang:         "zh-Hans",
		You:          "你",
		ReadOnly:     "只读",
		Truncated:    "分享的对话已截断。",
		Footer:       "由 Kin 分享。任何拿到此链接的人都能阅读这段对话。",
		MissingTitle: "此链接已失效",
		MissingBody:  "分享者已撤销该链接，或链接已过期。",
		DocMissing:   "链接不可用",
	}
)

func shareStringsFor(header string) shareStrings {
	for _, part := range strings.Split(header, ",") {
		tag := strings.TrimSpace(part)
		if tag == "" {
			continue
		}
		if i := strings.IndexByte(tag, ';'); i >= 0 {
			params := tag[i+1:]
			tag = strings.TrimSpace(tag[:i])
			// `q=0` means "not acceptable", not "least preferred".
			if q, ok := strings.CutPrefix(strings.TrimSpace(params), "q="); ok {
				if v, err := strconv.ParseFloat(strings.TrimSpace(q), 64); err == nil && v == 0 {
					continue
				}
			}
		}
		if tag == "*" {
			break
		}
		if strings.HasPrefix(strings.ToLower(tag), "zh") {
			return shareStringsZH
		}
		return shareStringsEN
	}
	return shareStringsEN
}

type sharePageData struct {
	S       shareStrings
	View    shareView
	When    string
	Missing bool
}

func shareWhen(ms int64) string {
	if ms <= 0 {
		return ""
	}
	return time.UnixMilli(ms).UTC().Format("2006-01-02 15:04 UTC")
}

// sharePageTemplate is deliberately standalone: no bundle, no fonts to fetch,
// no script. A shared link should read the same in five years.
var sharePageTemplate = template.Must(template.New("share").Parse(`<!doctype html>
<html lang="{{.S.Lang}}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<meta name="referrer" content="no-referrer" />
<title>{{if .Missing}}{{.S.DocMissing}}{{else}}{{.View.Title}}{{end}} · Kin</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0d0f12; color: #e6e8eb;
         font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; }
  main { max-width: 46rem; margin: 0 auto; padding: 32px 20px 64px; }
  header { border-bottom: 1px solid #24282e; padding-bottom: 16px; margin-bottom: 28px; }
  h1 { font-size: 20px; line-height: 1.35; margin: 0 0 6px; font-weight: 600; }
  .meta { color: #8a919b; font-size: 13px; }
  .turn { margin: 0 0 22px; }
  .who { font-size: 12px; letter-spacing: .04em; text-transform: uppercase; color: #8a919b; margin-bottom: 4px; }
  .turn.user .who { color: #7aa2f7; }
  .body { overflow-wrap: anywhere; }
  .body > :first-child { margin-top: 0; }
  .body > :last-child { margin-bottom: 0; }
  .body p { margin: 0 0 10px; }
  .body h1, .body h2, .body h3, .body h4 { font-size: 16px; margin: 16px 0 8px; font-weight: 600; }
  .body ul, .body ol { margin: 8px 0; padding-left: 22px; }
  .body li { margin: 2px 0; }
  .body blockquote { margin: 10px 0; padding-left: 12px; border-left: 2px solid #2f3540; color: #b6bcc5; }
  .body code { background: #11151b; border-radius: 4px; padding: 1px 5px;
               font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .body pre { background: #11151b; border: 1px solid #24282e; border-radius: 8px;
              padding: 10px 12px; margin: 10px 0; overflow-x: auto; }
  .body pre code { background: none; padding: 0; }
  .body a { color: #7aa2f7; }
  .body hr { border: 0; border-top: 1px solid #24282e; margin: 14px 0; }
  .body table { display: block; overflow-x: auto; border-collapse: collapse; margin: 10px 0; }
  .body th, .body td { border: 1px solid #24282e; padding: 5px 8px; text-align: left; }
  .turn.user .body { padding: 10px 14px; border-radius: 10px; background: #161a20; }
  footer { margin-top: 40px; color: #6b727c; font-size: 12px; border-top: 1px solid #24282e; padding-top: 16px; }
  .empty { color: #8a919b; }
</style>
</head>
<body>
<main>
{{if .Missing}}
  <h1>{{.S.MissingTitle}}</h1>
  <p class="empty">{{.S.MissingBody}}</p>
{{else}}
  <header>
    <h1>{{.View.Title}}</h1>
    <div class="meta">{{.View.Agent}}{{if .When}} · {{.When}}{{end}} · {{.S.ReadOnly}}</div>
  </header>
  {{range .View.Messages}}
  <div class="turn {{.Role}}">
    <div class="who">{{if eq .Role "user"}}{{$.S.You}}{{else}}{{if .Speaker}}{{.Speaker}}{{else}}{{$.View.Agent}}{{end}}{{end}}</div>
    <div class="body">{{.HTML}}</div>
  </div>
  {{end}}
  {{if .View.Truncated}}<p class="empty">{{.S.Truncated}}</p>{{end}}
  <footer>{{.S.Footer}}</footer>
{{end}}
</main>
</body>
</html>
`))
