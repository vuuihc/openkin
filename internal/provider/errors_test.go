package provider

import (
	"errors"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"
)

const (
	errTestURL = "https://api.example.com/v1/chat/completions"
	errCF520   = "<!DOCTYPE html><html><head><title>api.example.com | 520: Web server is returning an unknown error</title></head><body><div>Cloudflare Ray ID: 123</div></body></html>"
)

func TestHTTPStatusErrAndProviderErrorMessage(t *testing.T) {
	cases := []struct {
		name string
		code int
		body string
		want []string
		ban  []string
	}{
		{"openai json", 401, `{"error":{"message":"invalid api key"}}`, []string{"401", "invalid api key"}, nil},
		{"anthropic top msg", 400, `{"message":"bad request"}`, []string{"400", "bad request"}, nil},
		{"bare error string", 429, `{"error":"rate limit exceeded"}`, []string{"429", "rate limit exceeded"}, nil},
		{"broken json fallback", 500, `{bad`, []string{"500", `{bad`}, nil},
		{"cf 520 html", 520, errCF520, []string{"520", "cloudflare/origin unreachable"}, []string{"<html", "<title", "<!DOCTYPE"}},
		{"no title html", 502, `<html><body><p>Bad Gateway</p></body></html>`, []string{"502", "bad gateway"}, []string{"<html>"}},
		{"html title fallback", 403, `<html><head><title>Attention Required! | Cloudflare</title></head></html>`, []string{"403", "Attention Required! | Cloudflare"}, []string{"<html>"}},
		{"xml error", 503, `<?xml version="1.0"?><Error><Message>Unavailable</Message></Error>`, []string{"503", "service unavailable", "<Error>"}, nil},
		{"comment decoy title", 403, `<!-- <title>Decoy</title> --><html><head><title>Real 403</title></head></html>`, []string{"Real 403"}, []string{"Decoy"}},
		{"unterminated comment", 403, `<!-- <title>Hidden</title>`, []string{"provider HTTP 403"}, []string{"Hidden"}},
		{"casefold title", 403, `<html><head><title>Prefix ` + "\u023a" + ` Suffix</title></head><body>` + strings.Repeat("x", 40) + `</body></html>`, []string{"Prefix \u023a Suffix"}, nil},
		{"multiline collapse", 400, "line1\n  line2\tline3", []string{"line1 line2 line3"}, nil},
		{"dedup hint", 524, `{"error":{"message":"524 timeout at proxy"}}`, []string{"524 timeout at proxy"}, nil},
		{"empty body", 404, "", []string{"HTTP 404"}, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			msg := httpStatusErr(tc.code, errTestURL, tc.body).Error()
			for _, w := range tc.want {
				if !strings.Contains(msg, w) {
					t.Fatalf("got %q want %q", msg, w)
				}
			}
			for _, b := range tc.ban {
				if strings.Contains(msg, b) {
					t.Fatalf("got %q unwanted %q", msg, b)
				}
			}
		})
	}

	long := strings.Repeat("a", 299) + "失" + strings.Repeat("b", 50)
	got := httpStatusErr(400, errTestURL, long).Error()
	if !utf8.ValidString(got) || !strings.HasSuffix(got, "…") {
		t.Fatalf("utf8 truncation=%q", got)
	}
}

func TestFormatFinalProviderErrAndExcerpt(t *testing.T) {
	if got := formatFinalProviderErr(httpStatusErr(520, errTestURL, errCF520), 5).Error(); !strings.Contains(got, "5 attempts") || !strings.Contains(got, "520") {
		t.Fatalf("final 520=%q", got)
	}
	if code, ok := parseProviderHTTPStatus("provider http 524: timeout"); !ok || code != 524 {
		t.Fatalf("code=%d ok=%v", code, ok)
	}
	if got := formatFinalProviderErr(errors.New("dial timeout"), 1).Error(); !strings.Contains(got, "dial timeout") || strings.Contains(got, "attempts") {
		t.Fatalf("single=%q", got)
	}
	if got := formatFinalProviderErr(errors.New("request timed out"), 3).Error(); !strings.Contains(got, "3 attempts") {
		t.Fatalf("multi=%q", got)
	}
	if ex := bodyExcerpt("a\n\nb   c", 20); ex != "a b c" {
		t.Fatalf("excerpt=%q", ex)
	}
}

func TestChat520HTMLIntegration(t *testing.T) {
	var hits int
	_, client := newTestClient(t, false, func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.WriteHeader(520)
		_, _ = w.Write([]byte(errCF520))
	})
	ctx, cancel := testChatCtx()
	defer cancel()
	_, err := client.Chat(ctx, ChatRequest{Messages: []Message{{Role: "user", Content: "hi"}}})
	if err == nil || hits != chatMaxAttempts || strings.Contains(err.Error(), "<html") || !strings.Contains(err.Error(), "520") {
		t.Fatalf("hits=%d err=%v", hits, err)
	}
}
