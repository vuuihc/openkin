// Package sessioncatalog reads provider-owned JSONL session stores without copying their transcript into Kin's database.
package sessioncatalog

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/vuuihc/openkin/internal/agent"
)

const (
	FormatCodex  = "codex"
	FormatClaude = "claude"

	defaultMaxFiles     = 500
	defaultMaxFileBytes = 128 << 20
	maxLineBytes        = 8 << 20
	maxHistoryText      = 64 << 10
	maxTitleRunes       = 160
)

var opaqueSessionTitlePattern = regexp.MustCompile(
	`(?i)^(?:[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|[a-z0-9][a-z0-9_-]{23,})$`,
)

// FileCatalog is a bounded JSONL provider session catalog.
type FileCatalog struct {
	AgentID      string
	Format       string
	Roots        []string
	MaxFiles     int
	MaxFileBytes int64
}

type fileSession struct {
	info agent.SessionInfo
	path string
}

// List discovers provider sessions beneath configured local roots.
func (c *FileCatalog) List(ctx context.Context, q agent.SessionQuery) ([]agent.SessionInfo, error) {
	sessions, err := c.scan(ctx)
	if err != nil {
		return nil, err
	}
	query := strings.ToLower(strings.TrimSpace(q.Query))
	cwd := filepath.Clean(strings.TrimSpace(q.Cwd))
	filtered := make([]agent.SessionInfo, 0, len(sessions))
	for _, item := range sessions {
		if query != "" &&
			!strings.Contains(strings.ToLower(item.info.Title), query) &&
			!strings.Contains(strings.ToLower(item.info.Cwd), query) &&
			!strings.Contains(strings.ToLower(item.info.ExternalRef), query) {
			continue
		}
		if cwd != "." && cwd != "" && item.info.Cwd != cwd {
			continue
		}
		filtered = append(filtered, item.info)
	}
	limit := q.Limit
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}
	start := 0
	if q.Cursor != "" {
		n, err := strconv.Atoi(q.Cursor)
		if err != nil || n < 0 {
			return nil, fmt.Errorf("invalid session cursor")
		}
		start = n
	}
	if start >= len(filtered) {
		return []agent.SessionInfo{}, nil
	}
	end := start + limit
	if end > len(filtered) {
		end = len(filtered)
	}
	return filtered[start:end], nil
}

// Inspect loads one provider session's bounded metadata.
func (c *FileCatalog) Inspect(ctx context.Context, externalRef string) (agent.SessionInfo, error) {
	sessions, err := c.scan(ctx)
	if err != nil {
		return agent.SessionInfo{}, err
	}
	for _, item := range sessions {
		if item.info.ExternalRef == externalRef {
			return item.info, nil
		}
	}
	return agent.SessionInfo{}, os.ErrNotExist
}

// ReadHistory reads normalized message items directly from the source file.
func (c *FileCatalog) ReadHistory(ctx context.Context, externalRef string, q agent.HistoryQuery) (agent.HistoryPage, error) {
	info, err := c.sessionForRead(ctx, externalRef, q.SourceURI)
	if err != nil {
		return agent.HistoryPage{}, err
	}
	path := strings.TrimPrefix(info.SourceURI, "file://")
	st, err := os.Stat(path)
	if err != nil {
		return agent.HistoryPage{}, fmt.Errorf("stat session source: %w", err)
	}
	sourceRev := sourceRevision(st)
	limit := q.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 100 {
		limit = 100
	}
	if q.Tail || strings.TrimSpace(q.Before) != "" {
		return c.readHistoryBackward(ctx, path, info, sourceRev, st.Size(), q, limit)
	}
	startLine, startBlock, err := parseHistoryCursor(q.Cursor, sourceRev)
	if err != nil {
		return agent.HistoryPage{}, err
	}
	f, err := os.Open(path)
	if err != nil {
		return agent.HistoryPage{}, fmt.Errorf("open session source: %w", err)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), maxLineBytes)
	lineNo := 0
	items := make([]agent.HistoryItem, 0, limit)
	next := ""
	for sc.Scan() {
		raw := []byte(sc.Bytes())
		if lineNo < startLine {
			lineNo++
			continue
		}
		parsed := c.parseHistoryItems(raw, info, sourceRev, lineNo)
		if lineNo == startLine && startBlock > 0 {
			if startBlock >= len(parsed) {
				lineNo++
				continue
			}
			parsed = parsed[startBlock:]
		}
		if len(parsed) == 0 {
			lineNo++
			continue
		}
		remaining := limit - len(items)
		if len(parsed) > remaining {
			items = append(items, parsed[:remaining]...)
			next = encodeHistoryCursor(sourceRev, lineNo, startBlock+remaining)
			break
		}
		items = append(items, parsed...)
		startBlock = 0
		if len(items) >= limit {
			lineNo++
			break
		}
		lineNo++
	}
	if err := sc.Err(); err != nil {
		return agent.HistoryPage{}, fmt.Errorf("read session history: %w", err)
	}
	if next == "" && lineNo < countLines(path, maxLineBytes) {
		next = encodeHistoryCursor(sourceRev, lineNo, 0)
	}
	return agent.HistoryPage{Items: items, NextCursor: next, SourceRev: sourceRev}, nil
}

func (c *FileCatalog) readHistoryBackward(ctx context.Context, path string, info agent.SessionInfo, sourceRev string, size int64, q agent.HistoryQuery, limit int) (agent.HistoryPage, error) {
	if q.Tail && (strings.TrimSpace(q.Before) != "" || strings.TrimSpace(q.Cursor) != "") {
		return agent.HistoryPage{}, fmt.Errorf("tail cannot be combined with a cursor")
	}
	if q.Tail {
		return c.readHistoryWindow(ctx, path, info, sourceRev, size, 0, limit)
	}
	if before := strings.TrimSpace(q.Before); before != "" {
		offset, block, ok, err := parseHistoryOffsetCursor(before, sourceRev)
		if err != nil {
			return agent.HistoryPage{}, err
		}
		if ok {
			return c.readHistoryWindow(ctx, path, info, sourceRev, offset, block, limit)
		}
	}
	return c.readHistoryBackwardScan(ctx, path, info, sourceRev, q, limit)
}

func (c *FileCatalog) readHistoryBackwardScan(ctx context.Context, path string, info agent.SessionInfo, sourceRev string, q agent.HistoryQuery, limit int) (agent.HistoryPage, error) {
	if q.Tail && (strings.TrimSpace(q.Before) != "" || strings.TrimSpace(q.Cursor) != "") {
		return agent.HistoryPage{}, fmt.Errorf("tail cannot be combined with a cursor")
	}
	cutoffLine, cutoffBlock := -1, 0
	if before := strings.TrimSpace(q.Before); before != "" {
		line, block, err := parseHistoryCursor(before, sourceRev)
		if err != nil {
			return agent.HistoryPage{}, err
		}
		cutoffLine, cutoffBlock = line, block
	}
	f, err := os.Open(path)
	if err != nil {
		return agent.HistoryPage{}, fmt.Errorf("open session source: %w", err)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), maxLineBytes)

	type record struct {
		line  int
		items []agent.HistoryItem
	}
	var records []record
	total := 0
	firstItemLine := -1
	lineNo := 0
	for sc.Scan() {
		select {
		case <-ctx.Done():
			return agent.HistoryPage{}, ctx.Err()
		default:
		}
		if cutoffLine >= 0 && lineNo > cutoffLine {
			break
		}
		parsed := c.parseHistoryItems([]byte(sc.Bytes()), info, sourceRev, lineNo)
		if cutoffLine >= 0 && lineNo == cutoffLine {
			if cutoffBlock <= 0 {
				break
			}
			if cutoffBlock < len(parsed) {
				parsed = parsed[:cutoffBlock]
			}
		}
		if len(parsed) > 0 && firstItemLine < 0 {
			firstItemLine = lineNo
		}
		if len(parsed) > 0 {
			records = append(records, record{line: lineNo, items: parsed})
			total += len(parsed)
			for total > limit && len(records) > 1 {
				total -= len(records[0].items)
				records = records[1:]
			}
		}
		lineNo++
	}
	if err := sc.Err(); err != nil {
		return agent.HistoryPage{}, fmt.Errorf("read session history: %w", err)
	}
	items := make([]agent.HistoryItem, 0, total)
	prev := ""
	for index, rec := range records {
		if index == 0 && rec.line != firstItemLine {
			prev = encodeHistoryCursor(sourceRev, rec.line, 0)
		}
		for block, item := range rec.items {
			item.Cursor = encodeHistoryCursor(sourceRev, rec.line, block)
			items = append(items, item)
		}
	}
	return agent.HistoryPage{Items: items, PrevCursor: prev, SourceRev: sourceRev}, nil
}

func (c *FileCatalog) readHistoryWindow(ctx context.Context, path string, info agent.SessionInfo, sourceRev string, end int64, block, limit int) (agent.HistoryPage, error) {
	f, err := os.Open(path)
	if err != nil {
		return agent.HistoryPage{}, fmt.Errorf("open session source: %w", err)
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil {
		return agent.HistoryPage{}, fmt.Errorf("stat session source: %w", err)
	} else if st.Size() < end {
		return agent.HistoryPage{}, fmt.Errorf("stale history cursor")
	}

	type windowRecord struct {
		offset int64
		items  []agent.HistoryItem
	}
	// kept is newest first; it is reversed into reading order before returning.
	var kept []windowRecord
	total := 0

	if block > 0 {
		// The older half of a record the answer before this one had to cut.
		raw, err := readRecordAt(f, end)
		if err != nil {
			return agent.HistoryPage{}, err
		}
		parsed := c.parseHistoryItems(raw, info, sourceRev, int(end))
		if block < len(parsed) {
			parsed = parsed[:block]
		}
		if len(parsed) > 0 {
			kept = append(kept, windowRecord{offset: end, items: parsed})
			total += len(parsed)
		}
	}

	lower := end // the window reads records strictly before this offset
	window := int64(1 << 20)
	if window > lower {
		window = lower
	}
	// The seed stays across growth; the records read from the window do not,
	// because a wider window re-reads them.
	base, baseTotal := len(kept), total
	for {
		kept, total = kept[:base], baseTotal
		start := lower - window
		if start < 0 {
			start = 0
		}
		buf := make([]byte, lower-start)
		n, err := f.ReadAt(buf, start)
		if err != nil && !errors.Is(err, io.EOF) {
			return agent.HistoryPage{}, fmt.Errorf("read session source: %w", err)
		}
		buf = buf[:n]
		first := 0
		if start > 0 {
			nl := bytes.IndexByte(buf, '\n')
			if nl < 0 {
				// The whole window sits inside one record; reading more of the
				// same record cannot name a page boundary.
				window *= 2
				continue
			}
			first = nl + 1
		}
		type line struct {
			from, to int
			offset   int64
		}
		lines := make([]line, 0, 256)
		for i := first; i < len(buf); {
			nl := bytes.IndexByte(buf[i:], '\n')
			if nl < 0 {
				lines = append(lines, line{from: i, to: len(buf), offset: start + int64(i)})
				break
			}
			lines = append(lines, line{from: i, to: i + nl, offset: start + int64(i)})
			i += nl + 1
		}
		decided := false
		for n := len(lines) - 1; n >= 0; n-- {
			select {
			case <-ctx.Done():
				return agent.HistoryPage{}, ctx.Err()
			default:
			}
			sp := lines[n]
			parsed := c.parseHistoryItems(buf[sp.from:sp.to], info, sourceRev, int(sp.offset))
			if len(parsed) == 0 {
				continue
			}
			if len(kept) > 0 && total+len(parsed) > limit {
				// This record does not fit, so it is the boundary: everything
				// older belongs to the page before this one.
				decided = true
				break
			}
			kept = append(kept, windowRecord{offset: sp.offset, items: parsed})
			total += len(parsed)
			if total >= limit {
				// One item fits every record, so nothing older can fit either.
				decided = true
				break
			}
		}
		if decided || start == 0 {
			break
		}
		window *= 2
		if window > lower {
			window = lower
		}
	}

	prev := ""
	if len(kept) > 0 {
		oldest := kept[len(kept)-1]
		if oldest.offset > 0 {
			prev = encodeHistoryOffsetCursor(sourceRev, oldest.offset, 0)
		}
	}
	items := make([]agent.HistoryItem, 0, total)
	for n := len(kept) - 1; n >= 0; n-- {
		rec := kept[n]
		for blockIndex, item := range rec.items {
			item.Cursor = encodeHistoryOffsetCursor(sourceRev, rec.offset, blockIndex)
			items = append(items, item)
		}
	}
	return agent.HistoryPage{Items: items, PrevCursor: prev, SourceRev: sourceRev}, nil
}

// readRecordAt reads the one JSONL record that starts at offset.
func readRecordAt(f *os.File, offset int64) ([]byte, error) {
	var out []byte
	chunk := make([]byte, 64*1024)
	for len(out) < maxLineBytes {
		n, err := f.ReadAt(chunk, offset+int64(len(out)))
		if n > 0 {
			if nl := bytes.IndexByte(chunk[:n], '\n'); nl >= 0 {
				return append(out, chunk[:nl]...), nil
			}
			out = append(out, chunk[:n]...)
		}
		if errors.Is(err, io.EOF) {
			return out, nil
		}
		if err != nil {
			return nil, fmt.Errorf("read session source: %w", err)
		}
	}
	return nil, fmt.Errorf("session record longer than %d bytes", maxLineBytes)
}

func (c *FileCatalog) sessionForRead(ctx context.Context, externalRef, hint string) (agent.SessionInfo, error) {
	path, st, ok := c.containedSource(hint)
	if ok {
		ref, err := c.sourceExternalRef(ctx, path)
		if err == nil && ref != "" && strings.TrimSpace(ref) == strings.TrimSpace(externalRef) {
			return agent.SessionInfo{
				AgentID:      c.AgentID,
				ExternalRef:  ref,
				SourceURI:    "file://" + path,
				SourceCursor: sourceRevision(st),
				Status:       "idle",
				CreatedAt:    st.ModTime(),
				UpdatedAt:    st.ModTime(),
			}, nil
		}
	}
	return c.Inspect(ctx, externalRef)
}

func (c *FileCatalog) containedSource(hint string) (string, os.FileInfo, bool) {
	hint = strings.TrimSpace(hint)
	hint = strings.TrimSpace(strings.TrimPrefix(hint, "file://"))
	if hint == "" || !filepath.IsAbs(hint) || filepath.Ext(hint) != ".jsonl" {
		return "", nil, false
	}
	path := filepath.Clean(hint)
	root, rel, ok := containingRoot(c.Roots, path)
	if !ok || pathThroughSkippedDir(rel) {
		return "", nil, false
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", nil, false
	}
	resolvedRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", nil, false
	}
	resolvedRel, ok := relativeTo(resolvedRoot, resolved)
	if !ok || pathThroughSkippedDir(resolvedRel) {
		return "", nil, false
	}
	// A link as the final component is not something the walk returns either:
	// it skips the entry, whether or not the target is inside a root.
	st, err := os.Lstat(path)
	if err != nil || !st.Mode().IsRegular() {
		return "", nil, false
	}
	maxBytes := c.MaxFileBytes
	if maxBytes <= 0 {
		maxBytes = defaultMaxFileBytes
	}
	if st.Size() > maxBytes {
		return "", nil, false
	}
	return path, st, true
}

// containingRoot names the configured root a path is lexically under, with the
// path's position below it.
func containingRoot(roots []string, path string) (string, string, bool) {
	for _, root := range roots {
		root = filepath.Clean(strings.TrimSpace(root))
		if root == "" || root == "." {
			continue
		}
		if rel, ok := relativeTo(root, path); ok {
			return root, rel, true
		}
	}
	return "", "", false
}

// relativeTo answers path's position under root, and whether it is under it at
// all. The root itself is not a file, so it is not a position.
func relativeTo(root, path string) (string, bool) {
	rel, err := filepath.Rel(root, path)
	if err != nil || filepath.IsAbs(rel) ||
		rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", false
	}
	return rel, true
}

func pathThroughSkippedDir(rel string) bool {
	for _, part := range strings.Split(rel, string(filepath.Separator)) {
		if part == "subagents" || part == "tool-results" {
			return true
		}
	}
	return false
}

func (c *FileCatalog) sourceExternalRef(ctx context.Context, path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), maxLineBytes)
	var info agent.SessionInfo
	for i := 0; i < 4096 && sc.Scan(); i++ {
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		default:
		}
		c.applySummaryRecord(&info, sc.Bytes())
	}
	if err := sc.Err(); err != nil {
		return "", err
	}
	return info.ExternalRef, nil
}

func (c *FileCatalog) scan(ctx context.Context) ([]fileSession, error) {
	maxFiles := c.MaxFiles
	if maxFiles <= 0 {
		maxFiles = defaultMaxFiles
	}
	maxBytes := c.MaxFileBytes
	if maxBytes <= 0 {
		maxBytes = defaultMaxFileBytes
	}
	out := make([]fileSession, 0)
	seen := make(map[string]bool)
	for _, root := range c.Roots {
		root = filepath.Clean(strings.TrimSpace(root))
		if root == "" {
			continue
		}
		err := filepath.WalkDir(root, func(path string, d os.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			default:
			}
			if d.IsDir() {
				if d.Name() == "subagents" || d.Name() == "tool-results" {
					return filepath.SkipDir
				}
				return nil
			}
			if len(out) >= maxFiles || filepath.Ext(path) != ".jsonl" {
				return nil
			}
			if d.Type()&os.ModeSymlink != 0 || seen[path] {
				return nil
			}
			seen[path] = true
			info, err := c.summarize(ctx, path, maxBytes)
			if err != nil || info.ExternalRef == "" {
				return nil
			}
			out = append(out, fileSession{info: info, path: path})
			return nil
		})
		if err != nil && err != context.Canceled && err != context.DeadlineExceeded {
			return nil, fmt.Errorf("scan session root %q: %w", root, err)
		}
		if len(out) >= maxFiles {
			break
		}
	}
	disambiguateSessionTitles(out)
	return out, nil
}

func (c *FileCatalog) summarize(ctx context.Context, path string, maxBytes int64) (agent.SessionInfo, error) {
	st, err := os.Stat(path)
	if err != nil || st.Size() > maxBytes {
		if err == nil {
			err = fmt.Errorf("source exceeds %d bytes", maxBytes)
		}
		return agent.SessionInfo{}, err
	}
	f, err := os.Open(path)
	if err != nil {
		return agent.SessionInfo{}, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), maxLineBytes)
	var info agent.SessionInfo
	info.AgentID = c.AgentID
	info.SourceURI = "file://" + path
	info.SourceCursor = sourceRevision(st)
	info.Status = "idle"
	firstPrompt := ""
	for i := 0; i < 4096 && sc.Scan(); i++ {
		select {
		case <-ctx.Done():
			return agent.SessionInfo{}, ctx.Err()
		default:
		}
		raw := sc.Bytes()
		c.applySummaryRecord(&info, raw)
		if firstPrompt == "" {
			for _, item := range c.parseHistoryItems(raw, info, info.SourceCursor, i) {
				if item.Role == "user" && strings.TrimSpace(item.Text) != "" {
					firstPrompt = item.Text
					break
				}
			}
		}
	}
	if err := sc.Err(); err != nil {
		return agent.SessionInfo{}, err
	}
	if info.ExternalRef == "" {
		return agent.SessionInfo{}, os.ErrNotExist
	}
	if titleNeedsReadableFallback(info.Title, info.ExternalRef) {
		shortRef := shortSessionRef(info.ExternalRef)
		switch {
		case firstPrompt != "":
			info.Title = firstPrompt
		case filepath.Base(filepath.Clean(info.Cwd)) != ".":
			info.Title = c.AgentID + " · " + filepath.Base(filepath.Clean(info.Cwd)) + " · " + shortRef
		default:
			info.Title = c.AgentID + " session · " + shortRef
		}
	}
	info.Title = boundedTitle(info.Title, info.ExternalRef)
	info.UpdatedAt = st.ModTime()
	info.CreatedAt = st.ModTime()
	info.Capabilities = []agent.Capability{
		agent.CapabilitySessionList,
		agent.CapabilitySessionInspect,
		agent.CapabilitySessionHistoryRead,
		agent.CapabilitySessionAttach,
	}
	return info, nil
}

func titleNeedsReadableFallback(title, externalRef string) bool {
	title = strings.TrimSpace(title)
	externalRef = strings.TrimSpace(externalRef)
	return title == "" || title == externalRef || opaqueSessionTitlePattern.MatchString(title)
}

func shortSessionRef(externalRef string) string {
	externalRef = strings.TrimSpace(externalRef)
	runes := []rune(externalRef)
	if len(runes) > 12 {
		return string(runes[:8])
	}
	return externalRef
}

func disambiguateSessionTitles(sessions []fileSession) {
	counts := make(map[string]int, len(sessions))
	for _, session := range sessions {
		key := strings.ToLower(strings.TrimSpace(session.info.Title))
		if key != "" {
			counts[key]++
		}
	}
	used := make(map[string]bool, len(sessions))
	for i := range sessions {
		info := &sessions[i].info
		key := strings.ToLower(strings.TrimSpace(info.Title))
		if counts[key] <= 1 {
			used[key] = true
			continue
		}
		digest := sha256.Sum256([]byte(info.ExternalRef))
		suffixes := []string{
			shortSessionRef(info.ExternalRef),
			shortSessionRef(info.ExternalRef) + "-" + hex.EncodeToString(digest[:2]),
			hex.EncodeToString(digest[:6]),
		}
		assigned := false
		for _, suffix := range suffixes {
			candidate := titleWithSuffix(info.Title, suffix)
			candidateKey := strings.ToLower(candidate)
			if used[candidateKey] {
				continue
			}
			info.Title = candidate
			used[candidateKey] = true
			assigned = true
			break
		}
		if !assigned {
			info.Title = titleWithSuffix(info.Title, hex.EncodeToString(digest[:]))
			used[strings.ToLower(info.Title)] = true
		}
	}
}

func titleWithSuffix(title, suffix string) string {
	prefixLimit := maxTitleRunes - len([]rune(suffix)) - 3
	prefix := truncate(title, prefixLimit)
	return strings.TrimSpace(prefix) + " · " + suffix
}

func (c *FileCatalog) applySummaryRecord(info *agent.SessionInfo, raw []byte) {
	record, ok := decodeRecord(raw)
	if !ok {
		return
	}
	switch c.Format {
	case FormatClaude:
		if ref := stringValue(record["sessionId"]); ref != "" {
			info.ExternalRef = ref
		}
		if cwd := stringValue(record["cwd"]); cwd != "" {
			info.Cwd = filepath.Clean(cwd)
		}
		if title := firstNonEmpty(
			stringValue(record["customTitle"]),
			stringValue(record["summary"]),
			stringValue(record["title"]),
		); title != "" && info.Title == "" {
			info.Title = title
		}
	case FormatCodex:
		payload, _ := record["payload"].(map[string]any)
		if ref := stringValue(payload["session_id"]); ref != "" {
			info.ExternalRef = ref
		}
		if cwd := stringValue(payload["cwd"]); cwd != "" {
			info.Cwd = filepath.Clean(cwd)
		}
		if title := firstNonEmpty(
			stringValue(payload["title"]),
			stringValue(payload["session_title"]),
			stringValue(payload["summary"]),
		); title != "" && info.Title == "" {
			info.Title = title
		}
	}
}

func (c *FileCatalog) parseHistoryItems(raw []byte, info agent.SessionInfo, rev string, lineNo int) []agent.HistoryItem {
	record, ok := decodeRecord(raw)
	if !ok {
		return nil
	}
	switch c.Format {
	case FormatClaude:
		return parseClaudeHistoryItems(record, info, rev, lineNo)
	case FormatCodex:
		return parseCodexHistoryItems(record, info, rev, lineNo)
	default:
		return nil
	}
}

func parseCodexHistoryItems(record map[string]any, info agent.SessionInfo, rev string, lineNo int) []agent.HistoryItem {
	payload, _ := record["payload"].(map[string]any)
	id := firstNonEmpty(stringValue(payload["call_id"]), stringValue(record["ordinal"]))
	var item agent.HistoryItem
	switch stringValue(payload["type"]) {
	case "message":
		role := stringValue(payload["role"])
		if role != "user" && role != "assistant" {
			return nil
		}
		content, visible := codexVisibleContent(payload)
		if !visible {
			return nil
		}
		item = historyItem(
			info,
			rev,
			firstNonEmpty(id, strconv.Itoa(lineNo)),
			"message",
			role,
			"",
			contentText(content),
		)
	case "function_call":
		toolName := firstNonEmpty(stringValue(payload["name"]), "tool")
		text := "调用工具: " + toolName
		if arguments := safeToolSummary(payload["arguments"]); arguments != "" {
			text += "\n" + arguments
		}
		item = historyItem(
			info,
			rev,
			firstNonEmpty(id, strconv.Itoa(lineNo)),
			"tool_call",
			"tool",
			toolName,
			text,
		)
	case "function_call_output":
		text := "工具结果"
		if output := safeToolSummary(payload["output"]); output != "" {
			text += "\n" + output
		}
		item = historyItem(
			info,
			rev,
			firstNonEmpty(id, strconv.Itoa(lineNo)),
			"tool_result",
			"tool",
			"",
			text,
		)
	case "reasoning":
		text := firstNonEmpty(
			contentText(payload["summary"]),
			contentText(payload["content"]),
			jsonSummary(payload["summary"]),
			jsonSummary(payload["content"]),
		)
		item = historyItem(
			info,
			rev,
			firstNonEmpty(id, strconv.Itoa(lineNo)),
			"reasoning",
			"assistant",
			"",
			text,
		)
	default:
		return nil
	}
	if strings.TrimSpace(item.Text) == "" {
		return nil
	}
	return []agent.HistoryItem{item}
}

func parseClaudeHistoryItems(record map[string]any, info agent.SessionInfo, rev string, lineNo int) []agent.HistoryItem {
	typ := stringValue(record["type"])
	if typ != "user" && typ != "assistant" {
		return nil
	}
	if isInternalClaudeRecord(record) {
		return nil
	}
	msg, _ := record["message"].(map[string]any)
	role := stringValue(msg["role"])
	if role != "user" && role != "assistant" {
		return nil
	}
	id := firstNonEmpty(stringValue(record["uuid"]), strconv.Itoa(lineNo))
	content, ok := msg["content"].([]any)
	if !ok {
		text := contentText(msg["content"])
		if role == "user" && shouldStripClaudePromptBlocks(record) {
			text = stripInternalPromptBlocks(text)
		}
		item := historyItem(info, rev, id, "message", role, "", text)
		if strings.TrimSpace(item.Text) == "" {
			return nil
		}
		return []agent.HistoryItem{item}
	}
	items := make([]agent.HistoryItem, 0, len(content))
	for index, rawBlock := range content {
		block, ok := rawBlock.(map[string]any)
		if !ok {
			continue
		}
		blockID := firstNonEmpty(
			stringValue(block["id"]),
			stringValue(block["tool_use_id"]),
			fmt.Sprintf("%s:%d", id, index),
		)
		switch stringValue(block["type"]) {
		case "text":
			text := stringValue(block["text"])
			if role == "user" && shouldStripClaudePromptBlocks(record) {
				text = stripInternalPromptBlocks(text)
			}
			items = appendClaudeHistoryItem(items, historyItem(
				info,
				rev,
				blockID,
				"message",
				role,
				"",
				text,
			))
		case "thinking":
			items = appendClaudeHistoryItem(items, historyItem(
				info,
				rev,
				blockID,
				"reasoning",
				"assistant",
				"",
				stringValue(block["thinking"]),
			))
		case "tool_use":
			toolName := firstNonEmpty(stringValue(block["name"]), "tool")
			text := "调用工具: " + toolName
			if input := safeToolSummary(block["input"]); input != "" {
				text += "\n" + input
			}
			items = appendClaudeHistoryItem(items, historyItem(
				info,
				rev,
				blockID,
				"tool_call",
				"tool",
				toolName,
				text,
			))
		case "tool_result":
			text := "工具结果"
			if output := safeToolSummary(block["content"]); output != "" {
				text += "\n" + output
			}
			items = appendClaudeHistoryItem(items, historyItem(
				info,
				rev,
				blockID,
				"tool_result",
				"tool",
				"",
				text,
			))
		}
	}
	return items
}

func codexVisibleContent(payload map[string]any) (any, bool) {
	content := payload["content"]
	metadata, _ := payload["internal_chat_message_metadata_passthrough"].(map[string]any)
	rawKinds, _ := metadata["content_item_kinds"].([]any)
	if len(rawKinds) == 0 {
		return content, true
	}

	kinds := make([]string, 0, len(rawKinds))
	for _, raw := range rawKinds {
		kinds = append(kinds, stringValue(raw))
	}
	blocks, ok := content.([]any)
	if !ok {
		for _, kind := range kinds {
			if !codexInternalContentKind(kind) {
				return content, true
			}
		}
		return nil, false
	}

	visible := make([]any, 0, len(blocks))
	for index, block := range blocks {
		kind := ""
		if index < len(kinds) {
			kind = kinds[index]
		}
		if kind == "" || !codexInternalContentKind(kind) {
			visible = append(visible, block)
		}
	}
	if len(visible) == 0 {
		return nil, false
	}
	return visible, true
}

func codexInternalContentKind(kind string) bool {
	kind = strings.ToLower(strings.TrimSpace(kind))
	return strings.HasPrefix(kind, "plugins.") ||
		strings.HasPrefix(kind, "environments.") ||
		strings.HasPrefix(kind, "additional_content.")
}

// ClaudeRecordField reads one top-level field of a Claude Code transcript record.
type ClaudeRecordField func(name string) (value any, ok bool)

// ClaudeRecordClass says what a Claude Code record is to the timeline.
type ClaudeRecordClass int

const (
	// ClaudeRecordVisible is a record a person or the agent said.
	ClaudeRecordVisible ClaudeRecordClass = iota
	// ClaudeRecordCompactSummary is the handoff paragraph written after a compaction.
	ClaudeRecordCompactSummary
	// ClaudeRecordInternal is provider scaffolding: meta prompts, sidechains, synthetic turns, internal users.
	ClaudeRecordInternal
)

var claudeRecordFlags = []struct {
	name  string
	class ClaudeRecordClass
}{
	{"isCompactSummary", ClaudeRecordCompactSummary},
	{"isMeta", ClaudeRecordInternal},
	{"isSidechain", ClaudeRecordInternal},
	{"isSummary", ClaudeRecordInternal},
	{"isSynthetic", ClaudeRecordInternal},
}

// ClassifyClaudeRecord reports what the record is for the timeline.
func ClassifyClaudeRecord(field ClaudeRecordField) ClaudeRecordClass {
	for _, flag := range claudeRecordFlags {
		if value, ok := field(flag.name); ok {
			if set, ok := value.(bool); ok && set {
				return flag.class
			}
		}
	}
	if value, ok := field("userType"); ok {
		if userType, ok := value.(string); ok &&
			strings.EqualFold(strings.TrimSpace(userType), "internal") {
			return ClaudeRecordInternal
		}
	}
	return ClaudeRecordVisible
}

func mapClaudeRecordField(record map[string]any) ClaudeRecordField {
	return func(name string) (any, bool) {
		value, ok := record[name]
		return value, ok
	}
}

func isInternalClaudeRecord(record map[string]any) bool {
	return ClassifyClaudeRecord(mapClaudeRecordField(record)) != ClaudeRecordVisible
}

var internalPromptBlockTags = []string{
	"system-reminder",
	"environment_context",
	"permissions_instructions",
	"task-notification",
	"recommended_plugins",
	"multi_agent_mode",
}

func shouldStripClaudePromptBlocks(record map[string]any) bool {
	return strings.EqualFold(strings.TrimSpace(stringValue(record["entrypoint"])), "sdk-cli")
}

func stripInternalPromptBlocks(value string) string {
	original := value
	for _, tag := range internalPromptBlockTags {
		pattern := regexp.MustCompile(`(?is)<` + regexp.QuoteMeta(tag) + `\b[^>]*>(.*?)</` + regexp.QuoteMeta(tag) + `\s*>`)
		value = pattern.ReplaceAllStringFunc(value, func(block string) string {
			matches := pattern.FindStringSubmatch(block)
			if len(matches) < 2 || !likelyInternalPromptBody(tag, matches[1]) {
				return block
			}
			return ""
		})
	}
	if value == original {
		return strings.TrimSpace(original)
	}
	return strings.TrimSpace(value)
}

func likelyInternalPromptBody(tag, body string) bool {
	return len([]rune(strings.TrimSpace(body))) >= 64 && tag != ""
}

func appendClaudeHistoryItem(items []agent.HistoryItem, item agent.HistoryItem) []agent.HistoryItem {
	if strings.TrimSpace(item.Text) == "" {
		return items
	}
	return append(items, item)
}

func historyItem(
	info agent.SessionInfo,
	rev string,
	id string,
	kind string,
	role string,
	toolName string,
	text string,
) agent.HistoryItem {
	text, cut := truncateMarked(text, maxHistoryText)
	return agent.HistoryItem{
		AgentID:     info.AgentID,
		ExternalRef: info.ExternalRef,
		MessageID:   id,
		Kind:        kind,
		Role:        role,
		ToolName:    toolName,
		Text:        text,
		OccurredAt:  info.UpdatedAt,
		SourceRev:   rev,
		Truncated:   cut,
	}
}

func decodeRecord(raw []byte) (map[string]any, bool) {
	var record map[string]any
	if json.Unmarshal(raw, &record) != nil {
		return nil, false
	}
	return record, true
}

func parseHistoryCursor(cursor, sourceRev string) (line, block int, err error) {
	cursor = strings.TrimSpace(cursor)
	if cursor == "" {
		return 0, 0, nil
	}
	if parts := strings.SplitN(cursor, "|", 2); len(parts) == 2 {
		if parts[0] != sourceRev {
			return 0, 0, fmt.Errorf("stale history cursor")
		}
		cursor = parts[1]
	}
	parts := strings.Split(cursor, ":")
	if len(parts) > 2 {
		return 0, 0, fmt.Errorf("invalid history cursor")
	}
	line, err = strconv.Atoi(parts[0])
	if err != nil || line < 0 {
		return 0, 0, fmt.Errorf("invalid history cursor")
	}
	if len(parts) == 2 {
		block, err = strconv.Atoi(parts[1])
		if err != nil || block < 0 {
			return 0, 0, fmt.Errorf("invalid history cursor")
		}
	}
	return line, block, nil
}

func encodeHistoryCursor(sourceRev string, line, block int) string {
	position := strconv.Itoa(line)
	if block <= 0 {
		return sourceRev + "|" + position
	}
	return sourceRev + "|" + fmt.Sprintf("%s:%d", position, block)
}

func encodeHistoryOffsetCursor(sourceRev string, offset int64, block int) string {
	position := "o" + strconv.FormatInt(offset, 10)
	if block <= 0 {
		return sourceRev + "|" + position
	}
	return sourceRev + "|" + position + ":" + strconv.Itoa(block)
}

func parseHistoryOffsetCursor(cursor, sourceRev string) (offset int64, block int, ok bool, err error) {
	cursor = strings.TrimSpace(cursor)
	if cursor == "" {
		return 0, 0, false, nil
	}
	if parts := strings.SplitN(cursor, "|", 2); len(parts) == 2 {
		if parts[0] != sourceRev {
			return 0, 0, false, fmt.Errorf("stale history cursor")
		}
		cursor = parts[1]
	}
	if !strings.HasPrefix(cursor, "o") {
		return 0, 0, false, nil
	}
	position, rawBlock, hasBlock := strings.Cut(strings.TrimPrefix(cursor, "o"), ":")
	offset, err = strconv.ParseInt(position, 10, 64)
	if err != nil || offset < 0 {
		return 0, 0, false, fmt.Errorf("invalid history cursor")
	}
	if hasBlock {
		block, err = strconv.Atoi(rawBlock)
		if err != nil || block < 0 {
			return 0, 0, false, fmt.Errorf("invalid history cursor")
		}
	}
	return offset, block, true, nil
}

func recordText(record map[string]any, role string) string {
	msg, _ := record["message"].(map[string]any)
	if stringValue(msg["role"]) != role {
		return ""
	}
	return contentText(msg["content"])
}

func payloadText(payload map[string]any, role string) string {
	if stringValue(payload["type"]) != "message" || stringValue(payload["role"]) != role {
		return ""
	}
	return contentText(payload["content"])
}

func contentText(value any) string {
	switch v := value.(type) {
	case string:
		return v
	case []any:
		var parts []string
		for _, item := range v {
			if m, ok := item.(map[string]any); ok {
				kind := stringValue(m["type"])
				text := firstNonEmpty(
					stringValue(m["text"]),
					stringValue(m["input_text"]),
					stringValue(m["output_text"]),
				)
				switch kind {
				case "tool_use":
					text = "调用工具: " + firstNonEmpty(stringValue(m["name"]), "tool")
					if input := safeToolSummary(m["input"]); input != "" {
						text += "\n" + input
					}
				case "tool_result":
					text = "工具结果"
					if output := safeToolSummary(m["content"]); output != "" {
						text += "\n" + output
					}
				}
				if text != "" {
					parts = append(parts, text)
				}
			}
		}
		return strings.Join(parts, "\n")
	default:
		return ""
	}
}

func jsonSummary(value any) string {
	switch v := value.(type) {
	case string:
		return strings.TrimSpace(v)
	case nil:
		return ""
	default:
		raw, err := json.Marshal(v)
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(raw))
	}
}

const maxToolSummaryRunes = 12 << 10

var credentialAssignmentPattern = regexp.MustCompile(
	"(?i)([A-Za-z0-9_-]*(?:token|secret|password|api[_-]?key|credential|authorization|private[_-]?key|cookie)[A-Za-z0-9_-]*\\s*[:=]\\s*)([^\\s\"'`]+)",
)
var credentialQuotedAssignmentPattern = regexp.MustCompile(
	"(?i)([A-Za-z0-9_-]*(?:token|secret|password|api[_-]?key|credential|authorization|private[_-]?key|cookie)[A-Za-z0-9_-]*\\s*[:=]\\s*)([\"'])[^\"']*([\"'])",
)

func safeToolSummary(value any) string {
	if text, ok := value.(string); ok {
		var decoded any
		if json.Unmarshal([]byte(text), &decoded) == nil {
			value = decoded
		} else {
			return truncate(redactText(text), maxToolSummaryRunes)
		}
	}
	return truncate(jsonSummary(redactToolValue(value)), maxToolSummaryRunes)
}

func redactToolValue(value any) any {
	switch v := value.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		for key, item := range v {
			if sensitiveToolKey(key) {
				out[key] = "[redacted]"
				continue
			}
			out[key] = redactToolValue(item)
		}
		return out
	case []any:
		out := make([]any, len(v))
		redactNext := false
		for i, item := range v {
			if redactNext {
				out[i] = "[redacted]"
				redactNext = false
				continue
			}
			if flag, ok := item.(string); ok && sensitiveToolFlag(flag) {
				out[i] = flag
				redactNext = true
				continue
			}
			out[i] = redactToolValue(item)
		}
		return out
	case string:
		return redactText(v)
	default:
		return value
	}
}

func sensitiveToolKey(key string) bool {
	key = strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			return r
		}
		return -1
	}, strings.ToLower(key))
	for _, marker := range []string{
		"token", "secret", "password", "apikey", "authorization",
		"privatekey", "cookie", "accesskey", "credential", "clientsecret",
	} {
		if strings.Contains(key, marker) {
			return true
		}
	}
	return false
}

func redactText(value string) string {
	for _, marker := range []string{
		"Bearer ", "sk-", "ghp_", "xoxb-",
		"--token ", "--api-key ", "--apikey ", "--access-key ",
		"--access_key ", "--secret ", "--password ",
		"--token=", "--api-key=", "--apikey=", "--access-key=",
		"--access_key=", "--secret=", "--password=",
	} {
		value = redactCredentialMarker(value, marker)
	}
	value = credentialQuotedAssignmentPattern.ReplaceAllString(value, "${1}${2}[redacted]${3}")
	value = credentialAssignmentPattern.ReplaceAllString(value, "${1}[redacted]")
	return value
}

func sensitiveToolFlag(value string) bool {
	value = strings.ToLower(strings.TrimSpace(value))
	switch value {
	case "--token", "--api-key", "--apikey", "--access-key", "--access_key", "--secret", "--password":
		return true
	default:
		return false
	}
}

func redactCredentialMarker(value, marker string) string {
	index := strings.Index(value, marker)
	if index < 0 {
		return value
	}
	end := index + len(marker)
	if end < len(value) && (value[end] == '"' || value[end] == '\'') {
		quote := value[end]
		end++
		for end < len(value) && value[end] != quote {
			end++
		}
		if end < len(value) {
			end++
		}
		return value[:index] + marker + "[redacted]" + redactCredentialMarker(value[end:], marker)
	}
	for end < len(value) && !strings.ContainsRune(" \t\r\n\"'`", rune(value[end])) {
		end++
	}
	return value[:index] + marker + "[redacted]" + redactCredentialMarker(value[end:], marker)
}

func stringValue(value any) string {
	s, _ := value.(string)
	return s
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func truncate(value string, max int) string {
	cut, _ := truncateMarked(value, max)
	return cut
}

func truncateMarked(value string, max int) (string, bool) {
	value = strings.TrimSpace(value)
	runes := []rune(value)
	if len(runes) <= max {
		return value, false
	}
	if max <= 1 {
		return string(runes[:max]), true
	}
	return string(runes[:max-1]) + "…", true
}

func boundedTitle(value, fallback string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		value = strings.TrimSpace(fallback)
	}
	runes := []rune(value)
	if len(runes) > maxTitleRunes {
		runes = runes[:maxTitleRunes-1]
		return string(runes) + "…"
	}
	return string(runes)
}

func sourceRevision(info os.FileInfo) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%d:%d", info.Size(), info.ModTime().UnixNano())))
	return hex.EncodeToString(sum[:8])
}

func countLines(path string, maxLineBytes int) int {
	f, err := os.Open(path)
	if err != nil {
		return 0
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), maxLineBytes)
	n := 0
	for sc.Scan() {
		n++
	}
	return n
}
