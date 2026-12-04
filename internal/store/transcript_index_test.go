package store

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func appendPayload(t *testing.T, s *Store, taskID string, payload map[string]any) {
	t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.AppendEvent(context.Background(), taskID, "message", raw); err != nil {
		t.Fatal(err)
	}
}

func delta(text string) map[string]any {
	return map[string]any{
		"role":    "assistant",
		"content": []map[string]any{{"type": "text", "text": text}},
		"partial": true,
	}
}

func msgDoc(role, text string, extra ...map[string]any) map[string]any {
	m := map[string]any{
		"role":    role,
		"content": []map[string]any{{"type": "text", "text": text}},
		"partial": false,
	}
	for _, e := range extra {
		for k, v := range e {
			m[k] = v
		}
	}
	return m
}

func searchAll(t *testing.T, s *Store, q string) []TranscriptHit {
	t.Helper()
	hits, _, err := s.SearchTranscript(context.Background(), TranscriptSearchOpts{
		Scope: TaskScope{All: true},
		Query: q,
	})
	if err != nil {
		t.Fatal(err)
	}
	return hits
}

func TestTranscriptIndexStreamingAndReplacement(t *testing.T) {
	cases := []struct {
		name     string
		payloads []map[string]any
		query    string
		want     int
		contains string
		absent   []string
	}{
		{
			name:     "coalesces streamed deltas",
			payloads: []map[string]any{delta("please de"), delta("ploy the release"), delta(" carefully")},
			query:    "deploy the release", want: 1, contains: "deploy the release carefully",
		},
		{
			name:     "final replaces preview",
			payloads: []map[string]any{delta("rotate the old token"), msgDoc("assistant", "rotate the new token")},
			query:    "rotate the", want: 1, contains: "new", absent: []string{"old token"},
		},
		{
			name:     "blank final drops preview",
			payloads: []map[string]any{delta("the abandoned words"), msgDoc("assistant", "")},
			query:    "abandoned", want: 0,
		},
		{
			name: "partial-only adapter",
			payloads: []map[string]any{
				msgDoc("assistant", "the answer is ", map[string]any{"partial": true, "message_id": "chunk-1"}),
				msgDoc("assistant", "forty two", map[string]any{"partial": true, "message_id": "chunk-1"}),
			},
			query: "forty two", want: 1, contains: "the answer is forty two",
		},
		{
			name: "turn note final replaces preview",
			payloads: []map[string]any{
				msgDoc("assistant", "the abandoned words", map[string]any{"partial": true, "phase": "progress"}),
				msgDoc("assistant", "the settled words", map[string]any{"phase": "progress"}),
			},
			query: "settled", want: 1, absent: []string{"abandoned"},
		},
		{
			name: "stamped speakerless host replaced by final",
			payloads: []map[string]any{
				msgDoc("assistant", "HOSTNAME_TOKEN preview", map[string]any{"partial": true, "visibility": map[string]any{"task": true}, "message_id": "m1", "index": 0}),
				{"role": "assistant", "message_id": "m1", "index": 0, "content": []map[string]any{{"type": "text", "text": "HOSTNAME_TOKEN final"}}},
			},
			query: "HOSTNAME_TOKEN final", want: 1, absent: []string{"HOSTNAME_TOKEN preview"},
		},
	}

	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := openTestStore(t)
			id := fmt.Sprintf("01IDXSTR%02d", i)
			seedTask(t, s, id)
			for _, p := range tc.payloads {
				appendPayload(t, s, id, p)
			}
			hits := searchAll(t, s, tc.query)
			if len(hits) != tc.want {
				t.Fatalf("hits=%d want %d: %+v", len(hits), tc.want, hits)
			}
			if tc.contains != "" && !strings.Contains(hits[0].Snippet, tc.contains) {
				t.Fatalf("snippet=%q want %q", hits[0].Snippet, tc.contains)
			}
			for _, q := range tc.absent {
				if got := searchAll(t, s, q); len(got) != 0 {
					t.Fatalf("absent query %q returned %+v", q, got)
				}
			}
		})
	}
}

func TestTranscriptIndexStreamBoundaries(t *testing.T) {
	type ev struct {
		typ string
		doc map[string]any
		raw string
	}
	msg := func(doc map[string]any) ev { return ev{typ: "message", doc: doc} }

	cases := []struct {
		name   string
		agent  string
		events []ev
		want   map[string]int
		match  map[string]string
	}{
		{
			name: "identified messages stay apart and final replaces only itself",
			events: []ev{
				msg(msgDoc("assistant", "keep this text", map[string]any{"partial": true, "message_id": "m1", "index": 0})),
				msg(msgDoc("assistant", "the other answer", map[string]any{"partial": true, "message_id": "m2", "index": 0})),
				msg(msgDoc("assistant", "keep this text exactly", map[string]any{"message_id": "m1", "index": 0})),
			},
			want:  map[string]int{"keep this text": 1, "the other answer": 1, "keep this textthe other": 0},
			match: map[string]string{"keep this text": "exactly"},
		},
		{
			name: "same block id from two speakers stays apart",
			events: []ev{
				msg(msgDoc("assistant", "SHARED_ID_TOKEN from kin", map[string]any{"partial": true, "speaker": "kin", "message_id": "m1", "index": 0})),
				msg(msgDoc("assistant", "SHARED_ID_TOKEN from worker-b", map[string]any{"partial": true, "speaker": "worker-b", "message_id": "m1", "index": 0})),
				msg(msgDoc("assistant", "WORKER_FINAL_TOKEN", map[string]any{"speaker": "worker-b", "message_id": "m1", "index": 0})),
			},
			want: map[string]int{"SHARED_ID_TOKEN from kin": 1, "SHARED_ID_TOKEN from worker-b": 0, "WORKER_FINAL_TOKEN": 1},
		},
		{
			name: "visibility stamp separates stream",
			events: []ev{
				msg(msgDoc("assistant", "STAMP_TOKEN left", map[string]any{"partial": true, "speaker": "claude-code"})),
				msg(msgDoc("assistant", "STAMP_TOKEN right", map[string]any{"partial": true, "speaker": "claude-code", "visibility": map[string]any{"user": false}})),
			},
			want: map[string]int{"leftSTAMP_TOKEN right": 0, "STAMP_TOKEN": 2},
		},
		{
			name: "source orchestrator separates stream",
			events: []ev{
				msg(delta("beforeORIGIN_TOKEN")),
				msg(msgDoc("assistant", "ORIGIN_TOKEN mid", map[string]any{"partial": true, "source": "orchestrator"})),
				msg(delta("afterORIGIN_TOKEN")),
			},
			want: map[string]int{"beforeORIGIN_TOKENORIGIN_TOKEN": 0, "ORIGIN_TOKEN mid": 1},
		},
		{
			name:  "legacy worker row separates host stream",
			agent: "kinagent",
			events: []ev{
				msg(delta("LEGACY_TOKEN first half")),
				msg(msgDoc("assistant", "LEGACY_TOKEN worker", map[string]any{"speaker": "worker-b"})),
				msg(delta("LEGACY_TOKEN second half")),
			},
			want: map[string]int{"halfLEGACY_TOKEN": 0, "LEGACY_TOKEN": 3},
		},
		{
			name: "interleaved progress row ends stream",
			events: []ev{
				msg(delta("STREAM_TOKEN first half")),
				msg(msgDoc("reasoning", "thinking", map[string]any{"partial": true, "phase": "progress"})),
				msg(delta("STREAM_TOKEN second half")),
			},
			want: map[string]int{"first half STREAM_TOKEN second": 0, "STREAM_TOKEN": 2},
		},
		{
			name: "tool_use ends stream",
			events: []ev{
				msg(msgDoc("assistant", "first half ", map[string]any{"partial": true, "message_id": "m1", "index": 0})),
				{typ: "tool_use", raw: `{"speaker":"kin","name":"bash","input":{"command":"ls"}}`},
				msg(msgDoc("assistant", "second half", map[string]any{"partial": true, "message_id": "m1", "index": 0})),
			},
			want: map[string]int{"first half second half": 0, "first half": 1, "second half": 1},
		},
		{
			name: "task-only tool_use does not end stream",
			events: []ev{
				msg(delta("before STAMPED_STEP_TOKEN")),
				{typ: "tool_use", raw: `{"speaker":"claude-code","visibility":{"task":true},"name":"bash"}`},
				msg(delta("after STAMPED_STEP_TOKEN")),
			},
			want: map[string]int{"before STAMPED_STEP_TOKENafter": 1, "STAMPED_STEP_TOKEN": 1},
		},
		{
			name: "late legacy tool dump treated as step",
			events: []ev{
				msg(delta("BEFORE_DUMP_TOKEN ")),
				msg(map[string]any{"role": "assistant", "content": []map[string]any{{"type": "text", "text": "PROSEONLY_TOKEN prose\n**bash**\n```\nls\n```"}}}),
				msg(delta("AFTER_DUMP_TOKEN")),
			},
			want: map[string]int{"PROSEONLY_TOKEN": 0, "BEFORE_DUMP_TOKEN AFTER_DUMP_TOKEN": 0, "BEFORE_DUMP_TOKEN": 1},
		},
	}

	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := openTestStore(t)
			id := fmt.Sprintf("01IDXBND%02d", i)
			seedTask(t, s, id, func(tk *Task) {
				if tc.agent != "" {
					tk.Agent = tc.agent
				}
			})
			for _, e := range tc.events {
				if e.doc != nil {
					appendPayload(t, s, id, e.doc)
				} else if _, err := s.AppendEvent(context.Background(), id, e.typ, []byte(e.raw)); err != nil {
					t.Fatal(err)
				}
			}
			for q, want := range tc.want {
				hits := searchAll(t, s, q)
				if len(hits) != want {
					t.Fatalf("query %q: hits=%d want %d: %+v", q, len(hits), want, hits)
				}
				if sub, ok := tc.match[q]; ok && !strings.Contains(hits[0].Snippet, sub) {
					t.Fatalf("query %q snippet=%q want %q", q, hits[0].Snippet, sub)
				}
			}
		})
	}
}

func TestTranscriptIndexContentVisibilityAndShapes(t *testing.T) {
	ctx := context.Background()

	t.Run("process box and legacy summaries", func(t *testing.T) {
		s := openTestStore(t)
		id := "01IDXPROC"
		seedTask(t, s, id, func(tk *Task) { tk.Agent = "kinagent" })
		for _, p := range []map[string]any{
			msgDoc("reasoning", "HIDDEN_TOKEN thinking"),
			msgDoc("assistant", "HIDDEN_TOKEN progress", map[string]any{"phase": "progress"}),
			msgDoc("assistant", "HIDDEN_TOKEN worker", map[string]any{"visibility": map[string]any{"task": true, "user": false}, "speaker": "worker-a"}),
			msgDoc("assistant", "HIDDEN_TOKEN delegate", map[string]any{"source": "delegate"}),
			msgDoc("assistant", "HIDDEN_TOKEN orchestrator", map[string]any{"source": "orchestrator"}),
			msgDoc("assistant", "VISIBLE_TOKEN host answer", map[string]any{"speaker": "kinagent"}),
			msgDoc("assistant", "VISIBLE_TOKEN summary", map[string]any{"phase": "summary", "source": "orchestrator"}),
			msgDoc("assistant", "Done: shipped it", map[string]any{"source": "orchestrator"}),
			msgDoc("assistant", "完成：已合并", map[string]any{"source": "orchestrator"}),
		} {
			appendPayload(t, s, id, p)
		}
		for q, want := range map[string]int{"HIDDEN_TOKEN": 5, "VISIBLE_TOKEN": 2, "shipped it": 1, "已合并": 1} {
			if hits := searchAll(t, s, q); len(hits) != want {
				t.Fatalf("%q: hits=%d want %d: %+v", q, len(hits), want, hits)
			}
		}
	})

	t.Run("shapes malformed and upload redaction", func(t *testing.T) {
		s := openTestStore(t)
		id := "01IDXSHAPE"
		seedTask(t, s, id)
		if _, err := s.AppendEvent(ctx, id, "message", []byte(`{"role":`)); err != nil {
			t.Fatalf("malformed payload failed append: %v", err)
		}
		appendPayload(t, s, id, map[string]any{"role": "assistant", "content": "SHAPE_TOKEN string body", "partial": false})
		appendPayload(t, s, id, map[string]any{"role": "assistant", "text": "SHAPE_TOKEN flat field", "partial": false})
		appendPayload(t, s, id, msgDoc("user", "look at this\n\nAttached image:\n- shot.png: /Users/me/.kin/uploads/ab12.png"))

		for q, want := range map[string]int{"role": 0, "SHAPE_TOKEN": 2, "ab12.png": 0, "shot.png": 1, "look at this": 1} {
			if hits := searchAll(t, s, q); len(hits) != want {
				t.Fatalf("%q: hits=%d want %d: %+v", q, len(hits), want, hits)
			}
		}
	})
}

func TestTranscriptIndexTruncationAndEpoch(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)

	// Truncation at seq 2 drops seq 2, keeps seq 1, indexes replacement in new epoch.
	seedTask(t, s, "01IDXTRUNC1")
	appendPayload(t, s, "01IDXTRUNC1", msgDoc("user", "KEEP_TOKEN question"))
	appendPayload(t, s, "01IDXTRUNC1", msgDoc("assistant", "DROP_TOKEN answer"))
	if err := s.TruncateEventsFrom(ctx, "01IDXTRUNC1", 2); err != nil {
		t.Fatal(err)
	}
	appendPayload(t, s, "01IDXTRUNC1", msgDoc("assistant", "NEW_TOKEN answer"))
	for q, want := range map[string]int{"DROP_TOKEN": 0, "KEEP_TOKEN": 1, "NEW_TOKEN": 1} {
		if hits := searchAll(t, s, q); len(hits) != want {
			t.Fatalf("truncate %q: hits=%d want %d", q, len(hits), want)
		}
	}

	// Truncation past head keeps up with later appends.
	seedTask(t, s, "01IDXTRUNC2")
	appendPayload(t, s, "01IDXTRUNC2", msgDoc("user", "KEPT_TOKEN question"))
	if err := s.TruncateEventsFrom(ctx, "01IDXTRUNC2", 9); err != nil {
		t.Fatal(err)
	}
	appendPayload(t, s, "01IDXTRUNC2", msgDoc("assistant", "LATER_TOKEN answer"))
	for q, want := range map[string]int{"KEPT_TOKEN": 1, "LATER_TOKEN": 1} {
		if hits := searchAll(t, s, q); len(hits) != want {
			t.Fatalf("truncate past head %q: hits=%d want %d", q, len(hits), want)
		}
	}

	// ApplyRetryMutation removes retried answer and indexes retry prompt.
	seedTask(t, s, "01IDXRETRY")
	appendPayload(t, s, "01IDXRETRY", msgDoc("user", "OLD_QUESTION_TOKEN"))
	appendPayload(t, s, "01IDXRETRY", msgDoc("assistant", "OLD_ANSWER_TOKEN"))
	raw, _ := json.Marshal(msgDoc("user", "RETRY_TOKEN try again"))
	if _, err := s.ApplyRetryMutation(ctx, RetryMutation{
		TaskID: "01IDXRETRY", FromSeq: 2, ExpectedEventEpoch: 0, Prompt: "try again", UserPayload: raw,
	}); err != nil {
		t.Fatal(err)
	}
	for q, want := range map[string]int{"OLD_ANSWER_TOKEN": 0, "RETRY_TOKEN": 1} {
		if hits := searchAll(t, s, q); len(hits) != want {
			t.Fatalf("retry %q: hits=%d want %d", q, len(hits), want)
		}
	}

	// New epoch preserves kept timeline and indexes new epoch.
	seedTask(t, s, "01IDXEPOCH")
	appendPayload(t, s, "01IDXEPOCH", msgDoc("assistant", "OLD_EPOCH_TOKEN"))
	if _, err := s.db.Exec(`UPDATE tasks SET event_epoch = event_epoch + 1 WHERE id = ?`, "01IDXEPOCH"); err != nil {
		t.Fatal(err)
	}
	appendPayload(t, s, "01IDXEPOCH", msgDoc("assistant", "NEW_EPOCH_TOKEN"))
	for q, want := range map[string]int{"OLD_EPOCH_TOKEN": 1, "NEW_EPOCH_TOKEN": 1} {
		if hits := searchAll(t, s, q); len(hits) != want {
			t.Fatalf("epoch %q: hits=%d want %d", q, len(hits), want)
		}
	}
}

func TestTranscriptIndexBackfill(t *testing.T) {
	ctx := context.Background()

	t.Run("final backfill is idempotent", func(t *testing.T) {
		s := openTestStore(t)
		id := "01IDXBF1"
		seedTask(t, s, id)
		raw, _ := json.Marshal(msgDoc("assistant", "BACKFILL_TOKEN already here"))
		if _, err := s.db.Exec(`INSERT INTO events (task_id, seq, ts, type, payload) VALUES (?, 1, ?, 'message', ?)`, id, NowMilli(), string(raw)); err != nil {
			t.Fatal(err)
		}
		if _, err := s.db.Exec(`DELETE FROM transcript_index_state WHERE task_id = ?`, id); err != nil {
			t.Fatal(err)
		}
		if hits := searchAll(t, s, "BACKFILL_TOKEN"); len(hits) != 0 {
			t.Fatalf("raw event already indexed: %+v", hits)
		}
		for range 2 {
			if _, err := s.db.Exec(`DELETE FROM transcript_index_state WHERE task_id = ?`, id); err != nil {
				t.Fatal(err)
			}
			if err := s.backfillTranscriptIndex(ctx); err != nil {
				t.Fatal(err)
			}
		}
		hits := searchAll(t, s, "BACKFILL_TOKEN")
		if len(hits) != 1 || strings.Count(hits[0].Snippet, "already here") != 1 {
			t.Fatalf("backfill hits = %+v", hits)
		}
	})

	t.Run("partial tail watermark and stream boundaries", func(t *testing.T) {
		s := openTestStore(t)
		seedTask(t, s, "01IDXBF2")
		raw, _ := json.Marshal(delta("please deploy the release carefully"))
		if _, err := s.db.Exec(`INSERT INTO events (task_id, seq, ts, type, payload) VALUES (?, 1, ?, 'message', ?)`, "01IDXBF2", NowMilli(), string(raw)); err != nil {
			t.Fatal(err)
		}
		seedTask(t, s, "01IDXBF3")
		for i, ev := range []struct{ typ, payload string }{
			{"message", `{"role":"assistant","partial":true,"message_id":"m1","index":0,"content":[{"type":"text","text":"before "}]}`},
			{"tool_use", `{"speaker":"kin","name":"bash"}`},
			{"message", `{"role":"assistant","partial":true,"message_id":"m1","index":0,"content":[{"type":"text","text":"after"}]}`},
		} {
			if _, err := s.db.Exec(`INSERT INTO events (task_id, seq, ts, type, payload) VALUES (?, ?, ?, ?, ?)`, "01IDXBF3", i+1, NowMilli(), ev.typ, ev.payload); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.db.Exec(`DELETE FROM transcript_index_state WHERE task_id IN ('01IDXBF2', '01IDXBF3')`); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			if err := s.backfillTranscriptIndex(ctx); err != nil {
				t.Fatal(err)
			}
		}
		var states int
		if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM transcript_index_state WHERE task_id = '01IDXBF2'`).Scan(&states); err != nil || states != 1 {
			t.Fatalf("watermark states=%d err=%v", states, err)
		}
		if hits := searchAll(t, s, "carefullyplease"); len(hits) != 0 {
			t.Fatalf("partial tail replayed over itself: %+v", hits)
		}
		if hits := searchAll(t, s, "carefully"); len(hits) != 1 {
			t.Fatalf("partial tail missing: %+v", hits)
		}
		for q, want := range map[string]int{"before after": 0, "before ": 1, "after": 1} {
			if hits := searchAll(t, s, q); len(hits) != want {
				t.Fatalf("backfill boundary %q: hits=%d want %d", q, len(hits), want)
			}
		}
	})
}
