package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/store"
)

func TestRepoIdentityAndCI(t *testing.T) {
	for _, tc := range []struct {
		in     string
		want   Repo
		wantOK bool
	}{
		{"github.com/owner/repo", Repo{Owner: "owner", Name: "repo"}, true},
		{"GitHub.com/owner/repo", Repo{Owner: "owner", Name: "repo"}, true},
		{"github.com/owner/repo/extra", Repo{}, false},
		{"github.com/owner", Repo{}, false},
		{"gitlab.com/owner/repo", Repo{}, false},
		{"github.com//repo", Repo{}, false},
		{"", Repo{}, false},
	} {
		got, ok := ParseCanonical(tc.in)
		if ok != tc.wantOK || (ok && got != tc.want) {
			t.Fatalf("ParseCanonical(%q)=(%+v,%v) want (%+v,%v)", tc.in, got, ok, tc.want, tc.wantOK)
		}
	}
	if got := (Repo{Owner: "Owner", Name: "Repo"}).Canonical(); got != "github.com/owner/repo" {
		t.Fatalf("Canonical=%q", got)
	}

	for _, tc := range []struct {
		name        string
		checks      []checkResult
		wantState   string
		wantFailing []string
	}{
		{"empty", nil, CINone, nil},
		{"green", []checkResult{{name: "build", status: "completed", conclusion: "success"}}, CISuccess, nil},
		{"skipped", []checkResult{{name: "docs", status: "completed", conclusion: "skipped"}}, CISuccess, nil},
		{"failure", []checkResult{{name: "test", status: "completed", conclusion: "failure"}}, CIFailure, []string{"test"}},
		{"running beats failure", []checkResult{{name: "test", status: "completed", conclusion: "failure"}, {name: "lint", status: "in_progress"}}, CIPending, []string{"test"}},
		{"unknown conclusion", []checkResult{{name: "mystery", status: "completed", conclusion: "brand_new"}}, CIPending, nil},
	} {
		got := deriveCI(tc.checks)
		if got.State != tc.wantState || got.Total != len(tc.checks) || strings.Join(got.Failing, ",") != strings.Join(tc.wantFailing, ",") {
			t.Fatalf("%s: %+v", tc.name, got)
		}
	}

	for _, tc := range []struct{ state, wantStatus, wantConc, wantCI string }{
		{"success", "completed", "success", CISuccess},
		{"failure", "completed", "failure", CIFailure},
		{"error", "completed", "failure", CIFailure},
		{"pending", "in_progress", "pending", CIPending},
	} {
		st, conc := commitStatusAsCheck(tc.state)
		if st != tc.wantStatus || conc != tc.wantConc || deriveCI([]checkResult{{name: "ci", status: st, conclusion: conc}}).State != tc.wantCI {
			t.Fatalf("commitStatus(%q)=(%q,%q)", tc.state, st, conc)
		}
	}
}

func TestLookupPullRequestsAndCI(t *testing.T) {
	ctx := context.Background()
	repo := Repo{Owner: "owner", Name: "repo"}

	t.Run("query args and empty list", func(t *testing.T) {
		r := &fakeRunner{name: SourceGH, responses: map[string][]byte{"/repos/owner/repo/pulls": []byte(`[]`)}}
		res, err := lookup(ctx, r, repo, "kin/task/1/g1")
		if err != nil || res.PR != nil || len(r.calls) != 1 {
			t.Fatalf("res=%+v calls=%v err=%v", res, r.calls, err)
		}
		q := map[string]string{}
		for _, kv := range r.queries[0] {
			q[kv[0]] = kv[1]
		}
		if q["head"] != "owner:kin/task/1/g1" || q["state"] != "all" || q["per_page"] == "" {
			t.Fatalf("query=%v", q)
		}
	})

	t.Run("found PR, merged state, CI sources, deduplication, and fallbacks", func(t *testing.T) {
		for _, tc := range []struct {
			name      string
			responses map[string][]byte
			errs      map[string]error
			wantState string
			wantCI    string
			wantTotal int
			wantFail  string
		}{
			{
				name: "check-runs failure",
				responses: map[string][]byte{
					"/repos/owner/repo/pulls":                     []byte(`[{"number":42,"html_url":"https://github.com/owner/repo/pull/42","title":"Add","state":"open","base":{"ref":"main"},"head":{"sha":"abc123"}}]`),
					"/repos/owner/repo/commits/abc123/check-runs": []byte(`{"check_runs":[{"name":"build","status":"completed","conclusion":"success"},{"name":"test","status":"completed","conclusion":"failure"}]}`),
					"/repos/owner/repo/commits/abc123/status":     []byte(`{"state":"","statuses":[]}`),
				},
				wantState: "open", wantCI: CIFailure, wantTotal: 2, wantFail: "test",
			},
			{
				name: "external status failure merged with check-runs",
				responses: map[string][]byte{
					"/repos/owner/repo/pulls":                  []byte(`[{"number":7,"state":"open","head":{"sha":"abc"},"base":{"ref":"main"}}]`),
					"/repos/owner/repo/commits/abc/check-runs": []byte(`{"check_runs":[{"name":"build","status":"completed","conclusion":"success"}]}`),
					"/repos/owner/repo/commits/abc/status":     []byte(`{"state":"failure","statuses":[{"context":"ci/external","state":"failure"}]}`),
				},
				wantState: "open", wantCI: CIFailure, wantTotal: 2, wantFail: "ci/external",
			},
			{
				name: "deduplicates same job name across APIs",
				responses: map[string][]byte{
					"/repos/owner/repo/pulls":                  []byte(`[{"number":7,"state":"open","head":{"sha":"abc"},"base":{"ref":"main"}}]`),
					"/repos/owner/repo/commits/abc/check-runs": []byte(`{"check_runs":[{"name":"build","status":"completed","conclusion":"success"}]}`),
					"/repos/owner/repo/commits/abc/status":     []byte(`{"state":"success","statuses":[{"context":"build","state":"success"}]}`),
				},
				wantState: "open", wantCI: CISuccess, wantTotal: 1,
			},
			{
				name: "errored commit status fallback",
				responses: map[string][]byte{
					"/repos/owner/repo/pulls":                  []byte(`[{"number":7,"state":"open","head":{"sha":"abc"},"base":{"ref":"main"}}]`),
					"/repos/owner/repo/commits/abc/check-runs": []byte(`{"check_runs":[]}`),
					"/repos/owner/repo/commits/abc/status":     []byte(`{"state":"error","statuses":[{"context":"ci/old","state":"error"}]}`),
				},
				wantState: "open", wantCI: CIFailure, wantTotal: 1, wantFail: "ci/old",
			},
			{
				name: "merged state folded",
				responses: map[string][]byte{
					"/repos/owner/repo/pulls":                  []byte(`[{"number":7,"state":"closed","merged_at":"2026-01-01T00:00:00Z","head":{"sha":"abc"},"base":{"ref":"main"}}]`),
					"/repos/owner/repo/commits/abc/check-runs": []byte(`{"check_runs":[]}`),
					"/repos/owner/repo/commits/abc/status":     []byte(`{"state":"success","statuses":[]}`),
				},
				wantState: "merged", wantCI: CINone,
			},
			{
				name:      "unreadable checks leaves CI unknown",
				responses: map[string][]byte{"/repos/owner/repo/pulls": []byte(`[{"number":7,"state":"open","head":{"sha":"abc"},"base":{"ref":"main"}}]`)},
				errs: map[string]error{
					"/repos/owner/repo/commits/abc/check-runs": errors.New("boom"),
					"/repos/owner/repo/commits/abc/status":     errors.New("boom"),
				},
				wantState: "open", wantCI: CINone,
			},
			{
				name: "one unreadable CI source leaves CI unknown",
				responses: map[string][]byte{
					"/repos/owner/repo/pulls":                  []byte(`[{"number":7,"state":"open","head":{"sha":"abc"},"base":{"ref":"main"}}]`),
					"/repos/owner/repo/commits/abc/check-runs": []byte(`{"check_runs":[{"name":"build","status":"completed","conclusion":"success"}]}`),
				},
				errs:      map[string]error{"/repos/owner/repo/commits/abc/status": errors.New("boom")},
				wantState: "open", wantCI: CINone,
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				res, err := lookup(ctx, &fakeRunner{name: SourceGH, responses: tc.responses, errs: tc.errs}, repo, "b")
				if err != nil || res.PR == nil || res.PR.State != tc.wantState || res.PR.CI.State != tc.wantCI || res.PR.CI.Total != tc.wantTotal {
					t.Fatalf("res=%+v err=%v", res, err)
				}
				if tc.wantFail != "" && (len(res.PR.CI.Failing) != 1 || res.PR.CI.Failing[0] != tc.wantFail) {
					t.Fatalf("failing=%v want %q", res.PR.CI.Failing, tc.wantFail)
				}
			})
		}
	})

	t.Run("not found sentinel", func(t *testing.T) {
		r := &fakeRunner{name: SourceAnonymous, errs: map[string]error{"/repos/owner/repo/pulls": fmt.Errorf("%w: nope", ErrNotFound)}}
		if res, err := lookup(ctx, r, repo, "b"); !errors.Is(err, ErrNotFound) || res.PR != nil {
			t.Fatalf("res=%+v err=%v", res, err)
		}
	})
}

func TestHTTPReaderAndEscaping(t *testing.T) {
	for _, tc := range []struct {
		name    string
		status  int
		headers map[string]string
		wantErr error
		wantOK  bool
	}{
		{"ok", 200, nil, nil, true},
		{"not found", 404, nil, ErrNotFound, false},
		{"unauthorized", 401, nil, ErrNotAuthenticated, false},
		{"quota", 403, map[string]string{"X-RateLimit-Remaining": "0"}, ErrRateLimited, false},
		{"forbidden", 403, nil, nil, false},
		{"429", 429, nil, ErrRateLimited, false},
		{"500", 500, nil, nil, false},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("User-Agent") == "" {
				t.Error("missing User-Agent")
			}
			for k, v := range tc.headers {
				w.Header().Set(k, v)
			}
			w.WriteHeader(tc.status)
			_, _ = w.Write([]byte(`{"message":"body"}`))
		}))
		body, err := (&httpReader{client: srv.Client(), baseURL: srv.URL}).apiGet(context.Background(), "/repos/o/r/pulls", nil)
		srv.Close()
		if tc.wantOK {
			if err != nil || len(body) == 0 {
				t.Fatalf("%s: body=%d err=%v", tc.name, len(body), err)
			}
			continue
		}
		if err == nil || (tc.wantErr != nil && !errors.Is(err, tc.wantErr)) ||
			(tc.wantErr == nil && (errors.Is(err, ErrNotFound) || errors.Is(err, ErrNotAuthenticated) || errors.Is(err, ErrRateLimited))) {
			t.Fatalf("%s: err=%v want=%v", tc.name, err, tc.wantErr)
		}
	}

	var gotQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotQuery = r.URL.RawQuery
		_, _ = w.Write([]byte(`[]`))
	}))
	defer srv.Close()
	if _, err := (&httpReader{client: srv.Client(), baseURL: srv.URL}).apiGet(context.Background(), "/repos/o/r/pulls", [][2]string{
		{"head", "o:kin/task/1/g1"}, {"state", "all"}, {"per_page", "1"},
	}); err != nil {
		t.Fatal(err)
	}
	parsed, err := url.ParseQuery(gotQuery)
	if err != nil || parsed.Get("head") != "o:kin/task/1/g1" || parsed.Get("state") != "all" || parsed.Get("per_page") != "1" {
		t.Fatalf("query=%q err=%v", gotQuery, err)
	}

	for in, want := range map[string]string{
		"a&b=c": "a%26b%3Dc", "a b": "a%20b", "a#b": "a%23b", "a+b": "a%2Bb", "a%b": "a%25b", "plain1": "plain1",
		"café": "caf%C3%A9", "日本語": "%E6%97%A5%E6%9C%AC%E8%AA%9E", "emoji🚀": "emoji%F0%9F%9A%80",
	} {
		got := escapeQuery(in)
		dec, err := url.QueryUnescape(got)
		if got != want || err != nil || dec != in {
			t.Errorf("escapeQuery(%q)=%q dec=%q err=%v want %q", in, got, dec, err, want)
		}
	}
}

func TestReviewsAndHeaders(t *testing.T) {
	ctx := context.Background()
	repo := Repo{Owner: "owner", Name: "repo"}

	t.Run("reads preserves on error and writes empty array", func(t *testing.T) {
		r := &fakeRunner{
			name: SourceGH,
			responses: map[string][]byte{
				"/repos/owner/repo/pulls":                  []byte(`[{"number":7,"state":"open","head":{"sha":"abc"},"base":{"ref":"main"}}]`),
				"/repos/owner/repo/commits/abc/check-runs": []byte(`{"check_runs":[]}`),
				"/repos/owner/repo/commits/abc/status":     []byte(`{"state":"","statuses":[]}`),
				"/repos/owner/repo/pulls/7/reviews":        []byte(`[{"user":{"login":"alice"},"state":"COMMENTED","body":"Add test"},{"user":{"login":"bob"},"state":"APPROVED","body":"LGTM"}]`),
			},
		}
		res, err := lookup(ctx, r, repo, "b")
		if err != nil || !res.PR.ReviewsRead {
			t.Fatalf("res=%+v err=%v", res, err)
		}
		var got []review
		_ = json.Unmarshal([]byte(res.PR.Reviews), &got)
		if len(got) != 2 || got[0].Author != "alice" || got[1].State != "APPROVED" {
			t.Fatalf("reviews=%+v", got)
		}

		// Failed review read keeps previous stored array.
		prev := `[{"author":"a","state":"APPROVED","body":"ok"}]`
		r2 := &fakeRunner{
			name: SourceGH,
			responses: map[string][]byte{
				"/repos/owner/repo/pulls":                  r.responses["/repos/owner/repo/pulls"],
				"/repos/owner/repo/commits/abc/check-runs": []byte(`{"check_runs":[]}`),
				"/repos/owner/repo/commits/abc/status":     []byte(`{"state":"","statuses":[]}`),
			},
			errs: map[string]error{"/repos/owner/repo/pulls/7/reviews": errors.New("boom")},
		}
		svc, st := newTestService(t, r2)
		old := time.Now().Add(-time.Hour).UnixMilli()
		_ = st.RecordPRObservation(ctx, store.PRObservation{
			Repo: repo.Canonical(), HeadBranch: "b", TaskID: "t", Number: number(7), State: "open",
			Reviews: prev, Source: SourceGH, ObservedAt: &old, AttemptedAt: old,
		})
		res2, err := lookup(ctx, r2, repo, "b")
		if err != nil || res2.PR.ReviewsRead {
			t.Fatalf("res2=%+v err=%v", res2, err)
		}
		_ = svc.record(ctx, Target{TaskID: "t", Repo: repo, Branch: "b"}, res2, time.Now())
		if obs, _, _ := st.GetPRObservation(ctx, repo.Canonical(), "b"); obs.Reviews != prev {
			t.Fatalf("reviews=%q want %q", obs.Reviews, prev)
		}

		// Empty answer writes "[]".
		r2.errs = nil
		r2.responses["/repos/owner/repo/pulls/7/reviews"] = []byte(`[]`)
		res3, _ := lookup(ctx, r2, repo, "b")
		_ = svc.record(ctx, Target{TaskID: "t", Repo: repo, Branch: "b"}, res3, time.Now())
		if obs, _, _ := st.GetPRObservation(ctx, repo.Canonical(), "b"); obs.Reviews != "[]" {
			t.Fatalf("empty reviews=%q want []", obs.Reviews)
		}
	})

	t.Run("bounds newest 20 runes and follows last page link", func(t *testing.T) {
		mkReviews := func(n int) []map[string]any {
			out := make([]map[string]any, n)
			for i := 0; i < n; i++ {
				out[i] = map[string]any{"user": map[string]string{"login": fmt.Sprintf("r%02d", i)}, "state": "COMMENTED", "body": fmt.Sprintf("body %d", i)}
			}
			return out
		}
		raw := mkReviews(25)
		raw[24]["user"] = map[string]string{"login": strings.Repeat("a", 120)}
		raw[24]["body"] = strings.Repeat("b", 5000)
		raw[24]["state"] = "brand_new"
		raw[23]["body"] = strings.Repeat("日", 5000)
		b, _ := json.Marshal(raw)
		gotJSON, err := readReviews(ctx, &fakeRunner{name: SourceGH, responses: map[string][]byte{"/repos/owner/repo/pulls/7/reviews": b}}, repo, 7)
		if err != nil {
			t.Fatal(err)
		}
		var got []review
		_ = json.Unmarshal([]byte(gotJSON), &got)
		if len(got) != 20 || got[0].Author != "r05" || utf8.RuneCountInString(got[19].Author) != 100 ||
			utf8.RuneCountInString(got[19].Body) != 4000 || got[19].State != "UNKNOWN" ||
			!utf8.ValidString(got[18].Body) || utf8.RuneCountInString(got[18].Body) != 4000 || strings.Trim(got[18].Body, "日") != "" {
			t.Fatalf("bounded reviews=%+v", got[18:])
		}

		firstB, _ := json.Marshal([]map[string]any{{"user": map[string]string{"login": "ancient"}, "state": "COMMENTED", "body": "oldest"}})
		lastB, _ := json.Marshal(mkReviews(25))
		paginated := &fakeRunner{
			name: SourceGH,
			responses: map[string][]byte{
				"/repos/owner/repo/pulls/7/reviews":        firstB,
				"/repos/owner/repo/pulls/7/reviews?page=3": lastB,
			},
			links: map[string]string{
				"/repos/owner/repo/pulls/7/reviews": `<https://api.github.com/repos/owner/repo/pulls/7/reviews?per_page=100&page=3>; rel="last", <https://api.github.com/repos/owner/repo/pulls/7/reviews?per_page=100&page=2>; rel="next"`,
			},
		}
		gotJSON, err = readReviews(ctx, paginated, repo, 7)
		if err != nil {
			t.Fatal(err)
		}
		_ = json.Unmarshal([]byte(gotJSON), &got)
		if len(got) != 20 || got[0].Author != "r05" || got[19].Author != "r24" || len(paginated.queries) != 2 {
			t.Fatalf("paginated=%+v queries=%v", got, paginated.queries)
		}
	})

	body := `[{"id":1}]`
	link := `<https://api.github.com/repos/o/r/pulls/7/reviews?page=2>; rel="next"`
	gb, gl := splitGHHeaders([]byte("HTTP/2.0 200 OK\r\nContent-Type: application/json\r\nLink: " + link + "\r\n\r\n" + body))
	if string(gb) != body || gl != link {
		t.Fatalf("split=(%q,%q)", gb, gl)
	}
	if gb2, gl2 := splitGHHeaders([]byte(body)); string(gb2) != body || gl2 != "" {
		t.Fatalf("body-only=(%q,%q)", gb2, gl2)
	}
}
