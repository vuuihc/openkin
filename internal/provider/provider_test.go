package provider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestConfigHelpersAndListModels(t *testing.T) {
	if (Config{}).Configured() {
		t.Fatal("empty should not be configured")
	}
	if !(Config{BaseURL: "https://x.test/v1", Model: "m"}).Configured() {
		t.Fatal("missing model/url")
	}
	if norm := (Config{BaseURL: "https://api.openai.com/"}).Normalize(); norm.Kind != "openai-compatible" || norm.BaseURL != "https://api.openai.com/v1" {
		t.Fatalf("norm=%+v", norm)
	}
	for _, k := range []string{"", "sk-short", "sk-1234567890abcdef"} {
		m := MaskAPIKey(k)
		if k != "" && m == k {
			t.Fatalf("key leaked: %q -> %q", k, m)
		}
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" || r.Header.Get("Authorization") != "Bearer sk-list" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"bad auth"}}`))
			return
		}
		_, _ = io.WriteString(w, `{"data":[{"id":"z-model"},{"id":"a-model"}]}`)
	}))
	defer srv.Close()

	models, err := ListModels(context.Background(), Config{BaseURL: srv.URL, APIKey: "sk-list"})
	if err != nil || strings.Join(models, ",") != "a-model,z-model" {
		t.Fatalf("models=%v err=%v", models, err)
	}
	if _, err := ListModels(context.Background(), Config{BaseURL: srv.URL, APIKey: "wrong"}); err == nil {
		t.Fatal("expected 401")
	}
	if _, err := ListModels(context.Background(), Config{Kind: "anthropic", BaseURL: srv.URL}); err == nil {
		t.Fatal("expected unsupported kind")
	}
}

func TestOpenAICompatChatNonStreamAndMultimodal(t *testing.T) {
	for _, tc := range []struct {
		name         string
		cachedTokens *int
		wantReported bool
		wantCached   int
	}{
		{"absent", nil, false, 0},
		{"explicit zero", new(0), true, 0},
		{"positive", new(42), true, 42},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var gotBody map[string]any
			var deltaCalled bool
			_, c := newTestClient(t, false, func(w http.ResponseWriter, r *http.Request) {
				b, _ := io.ReadAll(r.Body)
				_ = json.Unmarshal(b, &gotBody)
				details := ""
				if tc.cachedTokens != nil {
					details = fmt.Sprintf(`,"prompt_tokens_details":{"cached_tokens":%d}`, *tc.cachedTokens)
				}
				_, _ = fmt.Fprintf(w, `{"model":"gpt-4o-mini","choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"hi","reasoning_content":"think"}}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15%s}}`, details)
			})
			ctx, cancel := testChatCtx()
			defer cancel()
			resp, err := c.Chat(ctx, ChatRequest{
				Messages: []Message{{Role: "user", Parts: []ContentPart{
					{Type: "text", Text: "look"},
					{Type: "image_url", ImageURL: &ImageURL{URL: "data:image/png;base64,AAA", Detail: "high"}},
				}}},
				OnContentDelta: func(string) { deltaCalled = true },
			})
			if err != nil || resp.Content != "hi" || resp.Reasoning != "think" || deltaCalled {
				t.Fatalf("resp=%+v delta=%v err=%v", resp, deltaCalled, err)
			}
			if resp.Usage.CacheReadReported != tc.wantReported || resp.Usage.CachedTokens != tc.wantCached {
				t.Fatalf("usage=%+v", resp.Usage)
			}
			msgs := gotBody["messages"].([]any)
			if _, isArr := msgs[0].(map[string]any)["content"].([]any); !isArr {
				t.Fatalf("expected multimodal array content: %#v", msgs[0])
			}
		})
	}
}

func TestOpenAICompatStreamingAndOverride(t *testing.T) {
	var deltas, reasonings strings.Builder
	var lastStreamFlag any
	_, c := newTestClient(t, true, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		lastStreamFlag = body["stream"]
		if body["stream"] == false {
			_, _ = io.WriteString(w, `{"model":"m","choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"sync"}}]}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		chunks := []string{
			`{"choices":[{"delta":{"reasoning_content":"r1"}}]}`,
			`{"choices":[{"delta":{"content":"hel"}}]}`,
			`{"choices":[{"delta":{"content":"lo","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"lookup","arguments":"{\"q\":"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"go\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":8,"completion_tokens":3,"total_tokens":11,"prompt_tokens_details":{"cached_tokens":2}}}`,
		}
		for _, ch := range chunks {
			_, _ = fmt.Fprintf(w, "data: %s\n\n", ch)
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	})

	ctx, cancel := testChatCtx()
	defer cancel()
	resp, err := c.Chat(ctx, ChatRequest{
		Messages:         []Message{{Role: "user", Content: "go"}},
		OnContentDelta:   func(s string) { deltas.WriteString(s) },
		OnReasoningDelta: func(s string) { reasonings.WriteString(s) },
	})
	if err != nil || resp.Content != "hello" || deltas.String() != "hello" || resp.Reasoning != "r1" || reasonings.String() != "r1" ||
		len(resp.ToolCalls) != 1 || resp.ToolCalls[0].Function.Name != "lookup" || resp.ToolCalls[0].Function.Arguments != `{"q":"go"}` ||
		!resp.Usage.CacheReadReported || resp.Usage.CachedTokens != 2 {
		t.Fatalf("stream resp=%+v deltas=%q err=%v", resp, deltas.String(), err)
	}

	syncResp, err := c.Chat(ctx, ChatRequest{Stream: new(false), Messages: []Message{{Role: "user", Content: "sync"}}})
	if err != nil || syncResp.Content != "sync" || lastStreamFlag != false {
		t.Fatalf("override=%+v stream=%v err=%v", syncResp, lastStreamFlag, err)
	}
}

func TestOpenAICompatRetries(t *testing.T) {
	var hits, notify int
	_, c := newTestClient(t, false, func(w http.ResponseWriter, r *http.Request) {
		hits++
		if hits == 1 {
			w.WriteHeader(524)
			_, _ = io.WriteString(w, "timeout")
			return
		}
		_, _ = io.WriteString(w, `{"model":"m","choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}]}`)
	})
	ctx := WithRetryNotify(context.Background(), func(attempt, max int, wait time.Duration, err error) { notify++ })
	resp, err := c.Chat(ctx, ChatRequest{Messages: []Message{{Role: "user", Content: "hi"}}})
	if err != nil || resp.Content != "ok" || hits != 2 || notify != 1 {
		t.Fatalf("hits=%d notify=%d resp=%+v err=%v", hits, notify, resp, err)
	}

	// Never retry stream after emitting a content delta.
	hits = 0
	_, sc := newTestClient(t, true, func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Content-Length", "9999")
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"part\"}}]}\n\n")
		if fl, ok := w.(http.Flusher); ok {
			fl.Flush()
		}
	})
	// Exhaust all attempts without delta callback, then stop after 1 attempt once OnContentDelta fires.
	if _, err := sc.Chat(context.Background(), ChatRequest{Messages: []Message{{Role: "user", Content: "hi"}}}); err == nil || hits != chatMaxAttempts {
		t.Fatalf("expected %d attempts without delta callback: hits=%d err=%v", chatMaxAttempts, hits, err)
	}
	hits = 0
	if _, err := sc.Chat(context.Background(), ChatRequest{
		Messages:       []Message{{Role: "user", Content: "hi"}},
		OnContentDelta: func(string) {},
	}); err == nil || hits != 1 {
		t.Fatalf("partial stream should not retry after delta: hits=%d err=%v", hits, err)
	}

	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	if isTransientProviderErr(canceled, errors.New("provider HTTP 524")) {
		t.Fatal("canceled ctx must stop retries")
	}
	if !isTransientProviderErr(context.Background(), errors.New("provider HTTP 524")) {
		t.Fatal("524 should be transient")
	}
}
