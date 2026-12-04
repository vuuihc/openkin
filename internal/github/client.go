package github

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/store"
)

// Source names where an observation came from.
const (
	SourceGH        = "gh"
	SourceAnonymous = "anonymous"
)

// CI states, in the vocabulary the console renders.
const (
	CINone    = store.CINone
	CIPending = store.CIPending
	CISuccess = store.CISuccess
	CIFailure = store.CIFailure
)

// CIStatus summarises the checks attached to one commit.
type CIStatus struct {
	State   string   `json:"state"`
	Total   int      `json:"total"`
	Passed  int      `json:"passed"`
	Failed  int      `json:"failed"`
	Pending int      `json:"pending"`
	Failing []string `json:"failing,omitempty"`
}

// PullRequest is what a successful query learned about one branch.
type PullRequest struct {
	Number     *int
	URL        string
	Title      string
	State      string // open | closed | merged
	IsDraft    bool
	BaseBranch string
	HeadOID    string
	CI         CIStatus
	// Reviews is the JSON array of {author, state, body} the last reviews read returned, oldest first.
	Reviews string
	// ReviewsRead reports that Reviews holds an answer from the forge.
	ReviewsRead bool
}

// reader answers the one question this package asks.
type reader interface {
	// Lookup returns the pull request whose head is branch, nil if there genuinely is none, and an error if the question could not be answered.
	Lookup(ctx context.Context, repo Repo, branch string) (*PullRequest, error)
	Name() string
}

type apiPull struct {
	Number   int     `json:"number"`
	HTMLURL  string  `json:"html_url"`
	Title    string  `json:"title"`
	State    string  `json:"state"`
	Draft    bool    `json:"draft"`
	MergedAt *string `json:"merged_at"`
	Base     struct {
		Ref string `json:"ref"`
	} `json:"base"`
	Head struct {
		SHA string `json:"sha"`
	} `json:"head"`
}

type apiCheckRuns struct {
	CheckRuns []struct {
		Name       string `json:"name"`
		Status     string `json:"status"`
		Conclusion string `json:"conclusion"`
	} `json:"check_runs"`
}

type apiCombinedStatus struct {
	State    string `json:"state"`
	Statuses []struct {
		Context string `json:"context"`
		State   string `json:"state"`
	} `json:"statuses"`
}

type apiRunner interface {
	apiGet(ctx context.Context, path string, query [][2]string) ([]byte, error)
	Name() string
}

type headerRunner interface {
	apiGetWithHeaders(ctx context.Context, path string, query [][2]string) ([]byte, string, error)
}

// getWithHeaders asks for a body and, when the transport can, the Link header
// that names the other pages of a list.
func getWithHeaders(ctx context.Context, runner apiRunner, path string, query [][2]string) ([]byte, string, error) {
	if h, ok := runner.(headerRunner); ok {
		return h.apiGetWithHeaders(ctx, path, query)
	}
	body, err := runner.apiGet(ctx, path, query)
	return body, "", err
}

// httpReader answers queries by calling the GitHub REST API directly. Used with
// no credential at all, which is enough for public repositories.
type httpReader struct {
	client  *http.Client
	baseURL string
}

func newHTTPReader() *httpReader {
	return &httpReader{
		client:  &http.Client{Timeout: 20 * time.Second},
		baseURL: "https://api.github.com",
	}
}

func (r *httpReader) Name() string { return SourceAnonymous }

func (r *httpReader) apiGet(ctx context.Context, path string, query [][2]string) ([]byte, error) {
	body, _, err := r.apiGetWithHeaders(ctx, path, query)
	return body, err
}

// apiGetWithHeaders is apiGet plus the response's Link header, which is the
// only place GitHub names the other pages of a list.
func (r *httpReader) apiGetWithHeaders(ctx context.Context, path string, query [][2]string) ([]byte, string, error) {
	url := r.baseURL + path
	if len(query) > 0 {
		parts := make([]string, 0, len(query))
		for _, kv := range query {
			parts = append(parts, kv[0]+"="+escapeQuery(kv[1]))
		}
		url += "?" + strings.Join(parts, "&")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	// GitHub rejects requests without a User-Agent.
	req.Header.Set("User-Agent", "openkin")

	resp, err := r.client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	// Bounded: a pull request payload is kilobytes, and the body of a failure
	// is worth reading only far enough to explain it.
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, "", err
	}
	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		return body, resp.Header.Get("Link"), nil
	case resp.StatusCode == http.StatusNotFound:
		return nil, "", fmt.Errorf("%w: GET %s", ErrNotFound, path)
	case resp.StatusCode == http.StatusUnauthorized:
		return nil, "", fmt.Errorf("%w: GET %s", ErrNotAuthenticated, path)
	case resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusTooManyRequests:
		// A secondary rate limit also lands on 403, so the header is what
		// distinguishes "slow down" from "you may not read this".
		if resp.Header.Get("X-RateLimit-Remaining") == "0" || resp.StatusCode == http.StatusTooManyRequests {
			return nil, "", fmt.Errorf("%w: GET %s", ErrRateLimited, path)
		}
		return nil, "", fmt.Errorf("github refused GET %s: %s", path, firstLine(body))
	default:
		return nil, "", fmt.Errorf("GET %s: HTTP %d: %s", path, resp.StatusCode, firstLine(body))
	}
}

// ghReader answers queries by shelling out to the user's GitHub CLI, which is
// already authenticated as them. No token passes through Kin.
type ghReader struct {
	client GHClient
}

func (r ghReader) Name() string { return SourceGH }

func (r ghReader) apiGet(ctx context.Context, path string, query [][2]string) ([]byte, error) {
	args := []string{"api", "--method", "GET", strings.TrimPrefix(path, "/")}
	for _, kv := range query {
		args = append(args, "-f", kv[0]+"="+kv[1])
	}
	return r.client.Run(ctx, args...)
}

func (r ghReader) apiGetWithHeaders(ctx context.Context, path string, query [][2]string) ([]byte, string, error) {
	args := []string{"api", "--method", "GET", "--include", strings.TrimPrefix(path, "/")}
	for _, kv := range query {
		args = append(args, "-f", kv[0]+"="+kv[1])
	}
	out, err := r.client.Run(ctx, args...)
	if err != nil {
		return nil, "", err
	}
	body, link := splitGHHeaders(out)
	return body, link, nil
}

func splitGHHeaders(out []byte) (body []byte, link string) {
	if !bytes.HasPrefix(out, []byte("HTTP/")) {
		return out, ""
	}
	for _, sep := range [][]byte{[]byte("\r\n\r\n"), []byte("\n\n")} {
		i := bytes.Index(out, sep)
		if i < 0 {
			continue
		}
		for _, line := range strings.Split(string(out[:i]), "\n") {
			line = strings.TrimRight(line, "\r")
			name, value, ok := strings.Cut(line, ":")
			if ok && strings.EqualFold(strings.TrimSpace(name), "Link") {
				link = strings.TrimSpace(value)
			}
		}
		return out[i+len(sep):], link
	}
	return out, ""
}

// LookupResult is one reader's answer, before it is written to the cache.
type LookupResult struct {
	// PR is nil when the query succeeded and there is no pull request.
	PR     *PullRequest
	Source string
}

func lookup(ctx context.Context, runner apiRunner, repo Repo, branch string) (LookupResult, error) {
	var pulls []apiPull
	body, err := runner.apiGet(ctx, fmt.Sprintf("/repos/%s/%s/pulls", repo.Owner, repo.Name), [][2]string{
		{"head", repo.Owner + ":" + branch},
		{"state", "all"},
		{"per_page", "1"},
	})
	if err != nil {
		return LookupResult{}, err
	}
	if err := json.Unmarshal(body, &pulls); err != nil {
		return LookupResult{}, fmt.Errorf("decode pull list from %s: %w", runner.Name(), err)
	}
	if len(pulls) == 0 {
		return LookupResult{Source: runner.Name()}, nil
	}

	pr := pulls[0]
	state := pr.State
	if pr.MergedAt != nil {
		state = "merged"
	}
	number := pr.Number
	out := &PullRequest{
		Number:     &number,
		URL:        pr.HTMLURL,
		Title:      pr.Title,
		State:      state,
		IsDraft:    pr.Draft,
		BaseBranch: pr.Base.Ref,
		HeadOID:    pr.Head.SHA,
		CI:         CIStatus{State: CINone},
	}

	if ci, err := readCI(ctx, runner, repo, pr.Head.SHA); err == nil {
		out.CI = ci
	}
	if reviews, err := readReviews(ctx, runner, repo, pr.Number); err == nil {
		out.Reviews = reviews
		out.ReviewsRead = true
	}
	return LookupResult{PR: out, Source: runner.Name()}, nil
}

func readCI(ctx context.Context, runner apiRunner, repo Repo, sha string) (CIStatus, error) {
	if sha == "" {
		return CIStatus{State: CINone}, nil
	}
	base := fmt.Sprintf("/repos/%s/%s/commits/%s", repo.Owner, repo.Name, sha)

	runs, err := readCheckRuns(ctx, runner, base)
	if err != nil {
		return CIStatus{}, err
	}
	statuses, err := readCommitStatuses(ctx, runner, base)
	if err != nil {
		return CIStatus{}, err
	}
	return deriveCI(mergeChecks(runs, statuses)), nil
}

func readCheckRuns(ctx context.Context, runner apiRunner, base string) ([]checkResult, error) {
	body, err := runner.apiGet(ctx, base+"/check-runs", [][2]string{{"per_page", "100"}})
	if err != nil {
		return nil, err
	}
	var runs apiCheckRuns
	if err := json.Unmarshal(body, &runs); err != nil {
		return nil, fmt.Errorf("decode check runs: %w", err)
	}
	checks := make([]checkResult, 0, len(runs.CheckRuns))
	for _, run := range runs.CheckRuns {
		checks = append(checks, checkResult{
			name:       run.Name,
			status:     run.Status,
			conclusion: run.Conclusion,
		})
	}
	return checks, nil
}

const (
	maxReviews      = 20
	maxReviewAuthor = 100
	maxReviewBody   = 4000
)

// apiReview mirrors the fields this package reads from GitHub's review payload.
type apiReview struct {
	User struct {
		Login string `json:"login"`
	} `json:"user"`
	State string `json:"state"`
	Body  string `json:"body"`
}

type review struct {
	Author string `json:"author"`
	State  string `json:"state"`
	Body   string `json:"body"`
}

func readReviews(ctx context.Context, runner apiRunner, repo Repo, number int) (string, error) {
	path := fmt.Sprintf("/repos/%s/%s/pulls/%d/reviews", repo.Owner, repo.Name, number)
	body, link, err := getWithHeaders(ctx, runner, path, [][2]string{{"per_page", "100"}})
	if err != nil {
		return "", err
	}
	var raw []apiReview
	if err := json.Unmarshal(body, &raw); err != nil {
		return "", fmt.Errorf("decode reviews: %w", err)
	}
	if last := linkRel(link, "last"); last != "" {
		// Page one is the page already in hand; following a link back to it
		// would spend a request to learn nothing.
		if page := pageOf(last); page > 1 {
			query := [][2]string{{"per_page", "100"}, {"page", strconv.Itoa(page)}}
			pageBody, _, pageErr := getWithHeaders(ctx, runner, path, query)
			if pageErr != nil {
				return "", pageErr
			}
			if err := json.Unmarshal(pageBody, &raw); err != nil {
				return "", fmt.Errorf("decode reviews: %w", err)
			}
		}
	}
	out, err := json.Marshal(newestReviews(raw, maxReviews))
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// newestReviews keeps the newest n of a list the forge returned oldest first,
// preserving their relative order, and bounds the text each one carries.
func newestReviews(raw []apiReview, n int) []review {
	if len(raw) > n {
		raw = raw[len(raw)-n:]
	}
	out := make([]review, 0, len(raw))
	for _, r := range raw {
		state := r.State
		switch state {
		case "APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED", "PENDING":
		default:
			// Never infer approval — or anything else — from a word this build
			// does not know.
			state = "UNKNOWN"
		}
		out = append(out, review{
			Author: boundRunes(r.User.Login, maxReviewAuthor),
			State:  state,
			Body:   boundRunes(r.Body, maxReviewBody),
		})
	}
	return out
}

// boundRunes truncates s to at most max runes, keeping the head and cutting at
// a rune boundary so the stored text stays valid UTF-8.
func boundRunes(s string, max int) string {
	if max <= 0 || utf8.RuneCountInString(s) <= max {
		return s
	}
	n := 0
	for i := range s {
		if n == max {
			return s[:i]
		}
		n++
	}
	return s
}

func linkRel(header, rel string) string {
	for _, part := range strings.Split(header, ",") {
		fields := strings.Split(part, ";")
		if len(fields) < 2 {
			continue
		}
		target := strings.TrimSpace(fields[0])
		if !strings.HasPrefix(target, "<") || !strings.HasSuffix(target, ">") {
			continue
		}
		target = target[1 : len(target)-1]
		for _, f := range fields[1:] {
			name, value, ok := strings.Cut(strings.TrimSpace(f), "=")
			if !ok || !strings.EqualFold(strings.TrimSpace(name), "rel") {
				continue
			}
			if strings.Trim(strings.TrimSpace(value), `"`) == rel {
				return target
			}
		}
	}
	return ""
}

// pageOf returns the page number a GitHub list URL points at, zero when it
// names none.
func pageOf(raw string) int {
	u, err := url.Parse(raw)
	if err != nil {
		return 0
	}
	n, err := strconv.Atoi(u.Query().Get("page"))
	if err != nil || n <= 0 {
		return 0
	}
	return n
}

func readCommitStatuses(ctx context.Context, runner apiRunner, base string) ([]checkResult, error) {
	body, err := runner.apiGet(ctx, base+"/status", nil)
	if err != nil {
		return nil, err
	}
	var combined apiCombinedStatus
	if err := json.Unmarshal(body, &combined); err != nil {
		return nil, fmt.Errorf("decode combined status: %w", err)
	}
	checks := make([]checkResult, 0, len(combined.Statuses))
	for _, s := range combined.Statuses {
		status, conclusion := commitStatusAsCheck(s.State)
		checks = append(checks, checkResult{name: s.Context, status: status, conclusion: conclusion})
	}
	return checks, nil
}

func mergeChecks(runs, statuses []checkResult) []checkResult {
	named := make(map[string]bool, len(runs))
	for _, c := range runs {
		if c.name != "" {
			named[c.name] = true
		}
	}
	for _, c := range statuses {
		if c.name != "" && named[c.name] {
			continue
		}
		runs = append(runs, c)
	}
	return runs
}

func commitStatusAsCheck(state string) (status, conclusion string) {
	switch state {
	case "pending":
		return "in_progress", state
	case "error":
		return "completed", "failure"
	default:
		return "completed", state
	}
}

type checkResult struct {
	name       string
	status     string
	conclusion string
}

func deriveCI(checks []checkResult) CIStatus {
	out := CIStatus{State: CINone, Total: len(checks)}
	for _, c := range checks {
		if c.status != "completed" {
			out.Pending++
			continue
		}
		switch c.conclusion {
		case "success", "skipped", "neutral":
			out.Passed++
		case "failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale":
			out.Failed++
			out.Failing = append(out.Failing, c.name)
		default:
			// An unrecognized conclusion is not evidence of success.
			out.Pending++
		}
	}
	switch {
	case out.Total == 0:
		out.State = CINone
	case out.Pending > 0:
		out.State = CIPending
	case out.Failed > 0:
		out.State = CIFailure
	default:
		out.State = CISuccess
	}
	return out
}

func escapeQuery(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9',
			c == '-', c == '_', c == '.', c == '~', c == ':', c == '/':
			b.WriteByte(c)
		default:
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func firstLine(body []byte) string {
	s := strings.TrimSpace(string(body))
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

// errBothFailed keeps the preferred source's error, which is the one that
// explains the machine rather than the fallback.
var errBothFailed = errors.New("neither credential source could answer")
