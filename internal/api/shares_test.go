package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/store"
)

func shareTestTask(t *testing.T, s *Server, id string) {
	t.Helper()
	seedTask(t, s.Store, id, func(tk *store.Task) {
		tk.Title, tk.Cwd, tk.Prompt, tk.Status = "Fix the build", "/work/app", "please fix", "finished"
	})
	for _, payload := range []string{
		`{"role":"user","speaker":"user","partial":false,"content":[{"type":"text","text":"fix the build"}]}`,
		`{"role":"assistant","partial":true,"content":[{"type":"text","text":"Look"}]}`,
		`{"role":"assistant","speaker":"claude-code","partial":false,"content":[{"type":"text","text":"Looking at it now."}]}`,
		`{"role":"assistant","sidechain":true,"partial":false,"content":[{"type":"text","text":"subagent chatter"}]}`,
		`{"role":"assistant","partial":false,"content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"Fixed."}]}`,
		`{"role":"user","speaker":"claude-code","partial":false,"content":[{"content":"tool echo with file contents"}]}`,
		`{"role":"assistant","speaker":"grok","partial":false,"visibility":{"user":false,"task":true},"content":[{"type":"text","text":"worker output"}]}`,
		`{"role":"assistant","speaker":"grok","partial":false,"visibility":{"task":true},"content":[{"type":"text","text":"half-written visibility"}]}`,
		`{"role":"assistant","speaker":"grok","partial":false,"content":[{"type":"text","text":"legacy worker output"}]}`,
		`{"role":"assistant","speaker":"grok","partial":false,"visibility":{"user":true,"task":true},"content":[{"type":"text","text":"worker speaking to the room"}]}`,
	} {
		if _, err := s.Store.AppendEvent(t.Context(), id, "message", json.RawMessage(payload)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Store.AppendEvent(t.Context(), id, "tool_use", json.RawMessage(`{"name":"Bash"}`)); err != nil {
		t.Fatal(err)
	}
}

func createShare(t *testing.T, s *Server, taskID, token string) string {
	t.Helper()
	body := doJSON[struct {
		Token string `json:"token"`
	}](t, s.Handler(), http.MethodPost, "/api/tasks/"+taskID+"/share", token, nil, http.StatusCreated)
	if len(body.Token) < 32 {
		t.Fatalf("short token %q", body.Token)
	}
	return body.Token
}

func appendShareText(t *testing.T, s *Server, taskID, text string) {
	t.Helper()
	payload, err := json.Marshal(map[string]any{
		"role": "assistant", "partial": false, "content": []map[string]string{{"type": "text", "text": text}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.AppendEvent(t.Context(), taskID, "message", payload); err != nil {
		t.Fatal(err)
	}
}

func TestSharePublishFilteringAndRendering(t *testing.T) {
	t.Run("publishes only visible conversation and escapes XSS", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()
		shareTestTask(t, s, "task-share")
		link := createShare(t, s, "task-share", token)

		view := doJSON[shareView](t, h, http.MethodGet, "/api/public/shares/"+link, "", nil, http.StatusOK)
		want := []shareMessage{
			{Role: "user", Text: "fix the build"},
			{Role: "assistant", Text: "Looking at it now."},
			{Role: "assistant", Text: "Fixed."},
			{Role: "assistant", Text: "worker speaking to the room", Speaker: "grok"},
		}
		if len(view.Messages) != len(want) || view.Title != "Fix the build" || view.Agent != "claude-code" {
			t.Fatalf("view = %+v", view)
		}
		for i, w := range want {
			if view.Messages[i].Role != w.Role || view.Messages[i].Text != w.Text {
				t.Fatalf("msg[%d]=%+v want %+v", i, view.Messages[i], w)
			}
		}

		page := doHTTP(t, h, http.MethodGet, "/s/"+link, "", nil)
		mustStatus(t, page, http.StatusOK)
		html := page.Body.String()
		for _, wantStr := range []string{"Fix the build", "Looking at it now.", "Fixed.", ">grok<"} {
			if !strings.Contains(html, wantStr) {
				t.Fatalf("missing %q", wantStr)
			}
		}
		for _, leaked := range []string{"subagent chatter", "tool echo", "Bash", "worker output", "half-written visibility", "legacy worker output"} {
			if strings.Contains(html, leaked) {
				t.Fatalf("leaked %q", leaked)
			}
		}

		seedTask(t, s.Store, "task-xss", func(tk *store.Task) { tk.Title = "<b>bold</b>"; tk.Agent = "kin"; tk.Status = "finished" })
		appendShareText(t, s, "task-xss", "<script>alert(1)</script>")
		xssHTML := doHTTP(t, h, http.MethodGet, "/s/"+createShare(t, s, "task-xss", token), "", nil).Body.String()
		if strings.Contains(xssHTML, "<script>alert(1)</script>") || !strings.Contains(xssHTML, "&lt;script&gt;alert(1)&lt;/script&gt;") {
			t.Fatalf("xss html=%s", xssHTML)
		}
	})

	t.Run("renders markdown without raw markup, huge blockquotes fallback, dense table renders", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()
		seedTask(t, s.Store, "task-md", func(tk *store.Task) { tk.Agent = "kin"; tk.Status = "finished" })
		msgs := []string{
			"**done**\n\n```go\nfmt.Println(\"hi\")\n```\n\n- one\n- two",
			`inline <script>alert(1)</script> and <img src=x onerror=alert(2)>`,
			`[click](javascript:alert(3)) and [docs](https://kin.example.com/docs)`,
			"first line\nsecond line",
			"| case | result |\n| --- | --- |\n| one | pass |",
			"![shot](https://attacker.example/p.gif)",
			"![<b>x</b>](a<script>alert(5)</script>)",
			"[loud](JaVaScRiPt:alert(4))",
		}
		for _, m := range msgs {
			appendShareText(t, s, "task-md", m)
		}
		link := createShare(t, s, "task-md", token)
		page := doHTTP(t, h, http.MethodGet, "/s/"+link, "", nil)
		mustStatus(t, page, http.StatusOK)
		if csp := page.Header().Get("Content-Security-Policy"); csp !=
			"default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" {
			t.Fatalf("CSP=%q", csp)
		}
		html := page.Body.String()
		for _, want := range []string{"<strong>done</strong>", "<pre><code", "<li>one</li>", "first line<br>", "<table>",
			"![shot](https://attacker.example/p.gif)", "![&lt;b&gt;x&lt;/b&gt;](a&lt;script&gt;alert(5)&lt;/script&gt;)",
			"&lt;script&gt;alert(1)&lt;/script&gt;", "&lt;img src=x onerror=alert(2)&gt;", `href="https://kin.example.com/docs"`} {
			if !strings.Contains(html, want) {
				t.Fatalf("missing %q", want)
			}
		}
		for _, bad := range []string{"<script", "<img", "**done**"} {
			if strings.Contains(html, bad) {
				t.Fatalf("unexpected %q", bad)
			}
		}
		if strings.Contains(strings.ToLower(html), `href="javascript:`) {
			t.Fatal("published javascript: link")
		}
		wire := doJSON[struct {
			Messages []map[string]json.RawMessage `json:"messages"`
		}](t, h, http.MethodGet, "/api/public/shares/"+link, "", nil, http.StatusOK)
		if len(wire.Messages) != len(msgs) {
			t.Fatalf("wire msgs=%d", len(wire.Messages))
		}
		allowed := map[string]bool{"role": true, "text": true, "ts": true, "speaker": true}
		for _, m := range wire.Messages {
			for k := range m {
				if !allowed[k] {
					t.Fatalf("unexpected field %q", k)
				}
			}
		}

		// Huge blockquote falls back to escaped source; dense table renders HTML table.
		seedTask(t, s.Store, "task-deep", func(tk *store.Task) { tk.Agent = "kin"; tk.Status = "finished" })
		appendShareText(t, s, "task-deep", strings.Repeat(strings.Repeat(">", 900)+"\n\n", 14))
		deepHTML := doHTTP(t, h, http.MethodGet, "/s/"+createShare(t, s, "task-deep", token), "", nil).Body.String()
		if strings.Contains(deepHTML, "<blockquote") || !strings.Contains(deepHTML, "&gt;&gt;&gt;") {
			t.Fatal("huge blockquote did not fall back to escaped source")
		}

		seedTask(t, s.Store, "task-table", func(tk *store.Task) { tk.Agent = "kin"; tk.Status = "finished" })
		tbl := "|a|b|\n|-|-|\n" + strings.Repeat("|a|b|\n", 2000)
		appendShareText(t, s, "task-table", tbl)
		tblHTML := doHTTP(t, h, http.MethodGet, "/s/"+createShare(t, s, "task-table", token), "", nil).Body.String()
		if !strings.Contains(tblHTML, "<table>") || strings.Contains(tblHTML, "|a|b|") {
			t.Fatal("dense table was not rendered as HTML")
		}
	})
}

func TestShareBudgetsLifecycleAndI18n(t *testing.T) {
	t.Run("legacy prompt clamp, byte budget, revoke, replace, state, auth, and Accept-Language", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()

		seedTask(t, s.Store, "task-prompt", func(tk *store.Task) {
			tk.Agent, tk.Status, tk.Prompt = "kin", "queued", strings.Repeat("y", 4*shareMessageBytes)
		})
		promptView := doJSON[shareView](t, h, http.MethodGet, "/api/public/shares/"+createShare(t, s, "task-prompt", token), "", nil, http.StatusOK)
		if len(promptView.Messages) != 1 || len(promptView.Messages[0].Text) > shareMessageBytes {
			t.Fatalf("prompt fallback = %+v", promptView.Messages)
		}

		seedTask(t, s.Store, "task-big", func(tk *store.Task) { tk.Agent, tk.Status = "kin", "finished" })
		line := strings.Repeat("x", shareMessageBytes-1)
		const count = 80
		for i := range count {
			appendShareText(t, s, "task-big", line+strconv.Itoa(i%10))
		}
		bigView := doJSON[shareView](t, h, http.MethodGet, "/api/public/shares/"+createShare(t, s, "task-big", token), "", nil, http.StatusOK)
		total := 0
		for _, m := range bigView.Messages {
			total += len(m.Text)
		}
		if len(bigView.Messages) >= count || !bigView.Truncated || total > shareTotalBytes+shareMessageBytes ||
			!strings.HasSuffix(bigView.Messages[len(bigView.Messages)-1].Text, strconv.Itoa((count-1)%10)) {
			t.Fatalf("bigView = len %d trunc=%v total=%d", len(bigView.Messages), bigView.Truncated, total)
		}

		// State hides token; recreate closes old; revoke closes link; failed replace keeps old; auth & 404.
		shareTestTask(t, s, "task-life")
		first := createShare(t, s, "task-life", token)
		stateRec := doHTTP(t, h, http.MethodGet, "/api/tasks/task-life/share", token, nil)
		mustStatus(t, stateRec, http.StatusOK)
		if strings.Contains(stateRec.Body.String(), first) {
			t.Fatal("state leaked token")
		}
		if st := mustJSON[shareState](t, stateRec); !st.Active || st.CreatedAt <= 0 {
			t.Fatalf("state=%+v", st)
		}

		// Accept-Language.
		for _, tc := range []struct {
			accept string
			wants  []string
		}{
			{"zh-CN,zh;q=0.9,en;q=0.8", []string{`lang="zh-Hans"`, "只读", "你", "Looking at it now."}},
			{"en-US,en;q=0.9", []string{`lang="en"`, "read-only"}},
			{"zh;q=0,en;q=0.9", []string{"read-only"}},
		} {
			html := doHTTP(t, h, http.MethodGet, "/s/"+first, "", nil, func(r *http.Request) {
				r.Header.Set("Accept-Language", tc.accept)
			}).Body.String()
			for _, w := range tc.wants {
				if !strings.Contains(html, w) {
					t.Fatalf("accept=%q missing %q", tc.accept, w)
				}
			}
		}

		second := createShare(t, s, "task-life", token)
		if second == first {
			t.Fatal("reused token")
		}
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/public/shares/"+first, "", nil), http.StatusNotFound)
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/public/shares/"+second, "", nil), http.StatusOK)

		live, ok, err := s.Store.ActiveSessionShare(t.Context(), "task-life", store.NowMilli())
		if err != nil || !ok {
			t.Fatalf("active share err=%v ok=%v", err, ok)
		}
		if err := s.Store.ReplaceSessionShare(t.Context(), store.SessionShare{
			ID: live.ID, TaskID: "task-life", TokenHash: "hash-other", CreatedAt: store.NowMilli(),
		}); err == nil {
			t.Fatal("duplicate id replace succeeded")
		}
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/public/shares/"+second, "", nil), http.StatusOK)

		mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/tasks/task-life/share", token, nil), http.StatusOK)
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/public/shares/"+second, "", nil), http.StatusNotFound)
		if page := doHTTP(t, h, http.MethodGet, "/s/"+second, "", nil); page.Code != http.StatusNotFound || !strings.Contains(page.Body.String(), "no longer available") {
			t.Fatalf("revoked page=%d %s", page.Code, page.Body.String())
		}
		if st := doJSON[shareState](t, h, http.MethodGet, "/api/tasks/task-life/share", token, nil, http.StatusOK); st.Active {
			t.Fatalf("still active: %+v", st)
		}

		for _, m := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
			mustStatus(t, doHTTP(t, h, m, "/api/tasks/nope/share", token, nil), http.StatusNotFound)
		}
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/task-life/share", "", nil), http.StatusUnauthorized)
	})

	t.Run("transcript caps, window, clamp, and string content", func(t *testing.T) {
		evs := make([]store.Event, shareMessageLimit+5)
		for i := range evs {
			evs[i] = store.Event{Seq: i + 1, Type: "message", Payload: json.RawMessage(`{"role":"user","content":[{"type":"text","text":"m` + strconv.Itoa(i) + `"}]}`)}
		}
		msgs, trunc := shareTranscript(evs, "kin")
		if !trunc || len(msgs) != shareMessageLimit || msgs[0].Text != "m5" || msgs[len(msgs)-1].Text != "m"+strconv.Itoa(len(evs)-1) {
			t.Fatalf("shareTranscript len=%d trunc=%v", len(msgs), trunc)
		}

		winEvs := make([]store.Event, shareEventLimit+1)
		for i := range winEvs {
			winEvs[i] = store.Event{Seq: i + 1, Type: "message"}
		}
		if kept, cut := shareWindow(winEvs); !cut || len(kept) != shareEventLimit || kept[0].Seq != 2 || kept[len(kept)-1].Seq != shareEventLimit+1 {
			t.Fatalf("shareWindow cut=%v len=%d", cut, len(kept))
		}
		if _, cut := shareWindow(winEvs[:shareEventLimit]); cut {
			t.Fatal("exact window reported cut")
		}

		clamped := clampShareText(strings.Repeat("字", shareMessageBytes))
		if len(clamped) > shareMessageBytes+len("…") || !strings.HasSuffix(clamped, "…") || clampShareText("short") != "short" {
			t.Fatalf("clamp=%d %q", len(clamped), clampShareText("short"))
		}

		strMsgs, _ := shareTranscript([]store.Event{{
			Seq: 1, Type: "message", Payload: json.RawMessage(`{"role":"assistant","speaker":"claude-code","content":"plain string content"}`),
		}}, "claude-code")
		if len(strMsgs) != 1 || strMsgs[0].Text != "plain string content" {
			t.Fatalf("strMsgs=%+v", strMsgs)
		}
	})
}
