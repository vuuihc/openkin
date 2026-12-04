import { describe, expect, it } from "vitest";
import type { TaskEvent } from "../../api/client";
import { extractChangedFiles } from "../../lib/changedFiles";
import { getLocale, setLocale, t } from "../../i18n";
import {
  buildChatItems,
  chatItemSeqRange,
  groupIntoTurns,
  isProgressCardRunning,
  mergeProcessRuns,
  noteLabelKey,
  noteNeedsAttribution,
  noteSourceOf,
  pendingRefSeqs,
  progressRows,
  roundEvidenceByTurn,
  roundsOf,
  shouldShowGenericThinking,
  summarizeProgressDetails,
  summarizeProgressStatus,
  type ChatItem,
  type NoteStep,
  type ProgressItem,
  type ToolStep,
  type Turn,
} from "./transcriptProjection";

type Payload = TaskEvent["payload"];
const VIS = { user: true, task: true };

const ev = (seq: number, type: string, payload: Payload, ts = seq): TaskEvent =>
  ({ task_id: "task-1", event_epoch: 0, seq, ts, type, payload });
const userMsg = (seq: number, text: string, extra: Payload = {}) =>
  ev(seq, "message", { role: "user", speaker: "user", content: [{ type: "text", text }], ...extra });
const assistantMsg = (seq: number, text: string, extra: Payload = {}) =>
  ev(seq, "message", { role: "assistant", speaker: "kin", content: [{ type: "text", text }], ...extra });
const reasonMsg = (seq: number, text: string, extra: Payload = {}) =>
  ev(seq, "message", { role: "reasoning", speaker: "kin", content: [{ type: "text", text }], ...extra });
const toolUse = (seq: number, name: string, id: string, extra: Payload = {}, ts = seq) =>
  ev(seq, "tool_use", { speaker: "kin", tool_use_id: id, name, visibility: VIS, ...extra }, ts);
const toolRes = (seq: number, id: string, extra: Payload = {}, ts = seq) =>
  ev(seq, "tool_result", { speaker: "kin", tool_use_id: id, output: "ok", ok: true, visibility: VIS, ...extra }, ts);
const planEv = (seq: number, entries: Array<{ content: string; status: string; priority?: string }>, extra: Payload = {}) =>
  ev(seq, "plan", { speaker: "acp", replaces: true, entries, ...extra });
const notesOf = (events: TaskEvent[], host = "kin"): NoteStep[] =>
  buildChatItems(events, host).filter((i): i is ProgressItem => i.kind === "progress").flatMap((i) => i.steps.filter((s): s is NoteStep => s.kind === "note"));
const toolsOf = (events: TaskEvent[], host = "kin"): ToolStep[] =>
  buildChatItems(events, host).filter((i): i is ProgressItem => i.kind === "progress").flatMap((i) => i.steps.filter((s): s is ToolStep => s.kind === "tool"));
const planNotes = (events: TaskEvent[], host = "acp"): NoteStep[] => notesOf(events, host).filter((s) => s.key.startsWith("plan-"));
const turnsOf = (events: TaskEvent[], host = "kin") => groupIntoTurns(buildChatItems(events, host), host);

function withLocale(locale: "en" | "zh", fn: () => void) {
  const before = getLocale();
  setLocale(locale);
  try {
    fn();
  } finally {
    setLocale(before);
  }
}

describe("transcriptProjection", () => {
  it("replaces Droid assistant and reasoning previews with authoritative messages", () => {
    const items = buildChatItems(
      [
        userMsg(1, "hello"),
        assistantMsg(2, "hel", { partial: true, message_id: "m1", index: 0 }),
        reasonMsg(3, "rea", { partial: true, message_id: "m1", index: 1 }),
        assistantMsg(4, "hello back", { partial: false, message_id: "m1", index: 0 }),
        reasonMsg(5, "reasoning complete", { partial: false, message_id: "m1", index: 1 }),
      ],
      "kin",
    );

    expect(items).toMatchObject([
      { kind: "message", speaker: "user", text: "hello" },
      {
        kind: "progress",
        steps: [
          { kind: "note", source: "reasoning", speaker: "kin", text: "reasoning complete", status: "done" },
        ],
      },
      { kind: "message", speaker: "kin", text: "hello back" },
    ]);
    expect(
      items.filter((i) => i.kind === "message" && (i.text === "hel" || i.text === "hello back")),
    ).toHaveLength(1);
  });

  it.each([
    ["droid (message_id + index)", { message_id: "m1", index: 0 }],
    ["claude-code (index only)", { index: 0 }],
    ["ACP (message_id only)", { message_id: "m1" }],
    ["kinagent (neither)", {}],
  ])("does not leave half an answer behind when a withdrawal lands mid-stream — %s", (_shape, ids) => {
    const items = buildChatItems(
      [
        userMsg(1, "ship it"),
        assistantMsg(2, "the parser is", { partial: true, ...ids }),
        ev(3, "notice", { code: "prompt_withdrawn", severity: "info", message: "withdrawn" }),
        assistantMsg(4, "the parser is fixed", { partial: true, ...ids }),
        assistantMsg(5, "the parser is fixed", { partial: false, ...ids }),
      ],
      "kin",
    );

    expect(items.flatMap((i) => (i.kind === "message" ? [i.text] : []))).toEqual([
      "ship it",
      "the parser is fixed",
    ]);
    expect(items.filter((i) => i.kind === "meta")).toHaveLength(1);
  });

  it("renders adapter notices in arrival order with severity prefixes", () => {
    expect(
      buildChatItems(
        [
          ev(1, "message", { role: "assistant", speaker: "acp", text: "working", partial: true }),
          ev(2, "notice", { severity: "warning", title: "session loaded without replay", message: "no replay" }),
          ev(3, "message", { role: "assistant", speaker: "acp", text: "finished", partial: false }),
        ],
        "acp",
      ),
    ).toMatchObject([
      { kind: "message", text: "working", partial: true },
      { kind: "meta", label: "! session loaded without replay: no replay" },
      { kind: "message", text: "finished" },
    ]);

    expect(
      buildChatItems(
        [
          ev(1, "notice", { speaker: "acp", severity: "info", message: "context used: 1 of 10" }),
          ev(2, "notice", { speaker: "acp", severity: "error", title: "disk", message: "the disk is full" }),
          ev(3, "notice", { speaker: "acp", severity: "warning", message: "slow" }),
        ],
        "acp",
      ),
    ).toMatchObject([
      { kind: "meta", label: "context used: 1 of 10" },
      { kind: "meta", label: "⚠ disk: the disk is full" },
      { kind: "meta", label: "! slow" },
    ]);
  });

  it("words a withdrawal note in the reader's language, not the daemon's", () => {
    const notes = () =>
      buildChatItems([
        ev(1, "notice", { code: "prompt_withdrawn", severity: "info", message: "A queued message was withdrawn before it was sent" }),
      ]);

    expect(notes()).toMatchObject([{ kind: "meta", label: t("chat.withdrawnNote") }]);
    withLocale("zh", () => {
      expect(notes()).toMatchObject([{ kind: "meta", label: "一条排队中的消息已在发送前撤回" }]);
      expect(buildChatItems([ev(2, "notice", { severity: "info", message: "context used: 1 of 10" })])).toMatchObject([
        { kind: "meta", label: "context used: 1 of 10" },
      ]);
    });
  });

  it("shows, updates, and withdraws the agent's plan as one coalesced line inside the process box", () => {
    const items = buildChatItems(
      [
        planEv(1, [
          { content: "read the config", status: "completed", priority: "high" },
          { content: "fix the parser", status: "in_progress" },
          { content: "run the tests", status: "pending" },
        ]),
        toolUse(2, "read_file", "call-1", { speaker: "acp", input: { path: "/tmp/x" } }),
        planEv(3, [
          { content: "read the config", status: "completed" },
          { content: "fix the parser", status: "completed" },
          { content: "run the tests", status: "in_progress" },
        ]),
      ],
      "acp",
    );

    const progress = items.filter((i): i is ProgressItem => i.kind === "progress");
    expect(progress).toHaveLength(1);
    const notes = progress[0].steps.filter((s) => s.kind === "note");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      key: "plan-1",
      text: "✓ read the config · ✓ fix the parser · ▸ run the tests",
      status: "running",
    });
    expect(progress[0].steps.map((s) => s.kind)).toEqual(["note", "tool"]);

    const withdrawn = buildChatItems(
      [planEv(1, [{ content: "step one", status: "pending" }]), planEv(2, [])],
      "acp",
    );
    expect(withdrawn).toMatchObject([{ kind: "progress", steps: [{ kind: "note", text: "计划已被 agent 撤回" }] }]);
  });

  const interruptEvents = (): TaskEvent[] => [
    userMsg(1, "write the plan"),
    assistantMsg(2, "here is the first half", { partial: true, message_id: "m1", index: 0 }),
    userMsg(3, "stop, go another way", { source: "interrupt", interrupted: true }),
  ];

  it("marks the round an interrupt cut directly above the interrupting message", () => {
    const items = buildChatItems(interruptEvents(), "kin");
    expect(items.filter((i) => i.kind === "meta")).toMatchObject([{ kind: "meta", label: t("chat.interruptedNote") }]);
    expect(items.some((i) => i.kind === "message" && i.text === "here is the first half")).toBe(true);
    const markIndex = items.findIndex((i) => i.kind === "meta");
    const interruptIndex = items.findIndex((i) => i.kind === "message" && i.text === "stop, go another way");
    expect(interruptIndex).toBe(markIndex + 1);

    withLocale("zh", () => {
      expect(buildChatItems(interruptEvents(), "kin").find((i) => i.kind === "meta")?.label).toContain("已打断");
    });
  });

  it("marks only interrupting messages and suppresses trailing cancel noise", () => {
    const followUp = buildChatItems(
      [userMsg(1, "go"), assistantMsg(2, "ok"), userMsg(3, "and then", { source: "follow_up" })],
      "kin",
    );
    expect(followUp.filter((i) => i.kind === "meta")).toHaveLength(0);

    const twice = buildChatItems(
      [
        userMsg(1, "one"),
        assistantMsg(2, "a"),
        userMsg(3, "two", { source: "interrupt", interrupted: true }),
        assistantMsg(4, "b"),
        userMsg(5, "three", { source: "interrupt", interrupted: true }),
      ],
      "kin",
    );
    expect(twice.filter((i) => i.kind === "meta")).toHaveLength(2);

    const withCancel = buildChatItems([...interruptEvents(), ev(4, "error", { message: "canceled" })], "kin");
    expect(withCancel.filter((i) => i.kind === "meta")).toHaveLength(1);
    expect(withCancel.some((i) => i.kind === "error")).toBe(false);
  });

  const stoppedEvents = (): TaskEvent[] => [
    userMsg(1, "write the plan"),
    ev(2, "task_started", {}),
    assistantMsg(3, "here is the first half", { partial: true, message_id: "m1", index: 0 }),
    toolUse(4, "bash", "call-1"),
    ev(5, "error", { message: "canceled" }),
    ev(6, "result", { is_error: true }),
  ];

  const silentlyStoppedEvents = (): TaskEvent[] => stoppedEvents().slice(0, 4);

  it("marks a round a bare Stop canceled in the reader's language and settles its tools", () => {
    const items = buildChatItems(stoppedEvents(), "kin");
    expect(items.some((i) => i.kind === "error")).toBe(false);
    expect(items).toMatchObject([
      { kind: "message", text: "write the plan" },
      { kind: "message", text: "here is the first half" },
      { kind: "progress", steps: [{ kind: "tool", status: "done" }] },
      { kind: "meta", label: t("chat.stoppedNote") },
    ]);

    withLocale("en", () => {
      expect(buildChatItems(stoppedEvents(), "kin").find((i) => i.kind === "meta")).toMatchObject({
        label: "Stopped this round",
      });
    });
    withLocale("zh", () => {
      const zhMark = buildChatItems(stoppedEvents(), "kin").find((i) => i.kind === "meta");
      expect(zhMark?.label).toContain("已停止本轮");
    });
  });

  it("does not add a stop mark when an interrupt already marked the round", () => {
    const items = buildChatItems(
      [
        userMsg(1, "write the plan"),
        ev(2, "task_started", {}),
        assistantMsg(3, "here is the first half", { partial: true, message_id: "m1", index: 0 }),
        userMsg(4, "stop, go another way", { source: "interrupt", interrupted: true }),
        ev(5, "error", { message: "canceled" }),
        ev(6, "result", { is_error: true }),
      ],
      "kin",
    );
    const labels = items.flatMap((i) => (i.kind === "meta" ? [i.label] : []));
    expect(labels).toEqual([t("chat.interruptedNote")]);
  });

  it.each([
    [
      "worker-only cancel",
      [
        ev(1, "task_started", { speaker: "worker-1", visibility: { user: false, task: true } }),
        ev(2, "error", { speaker: "worker-1", visibility: { user: false, task: true }, message: "canceled" }),
        ev(3, "result", { speaker: "worker-1", visibility: { user: false, task: true }, is_error: true }),
      ],
    ],
    [
      "worker cancel inside host round",
      [
        userMsg(1, "go"),
        ev(2, "task_started", {}),
        ev(3, "error", { message: "canceled", speaker: "worker-1", visibility: { user: false, task: true } }),
        ev(4, "result", { is_error: true }),
      ],
    ],
    [
      "recovered cancel (is_error: false)",
      [userMsg(1, "go"), ev(2, "task_started", {}), assistantMsg(3, "ok"), ev(4, "error", { message: "canceled" }), ev(5, "result", { is_error: false })],
    ],
    ["window start without round", [ev(1, "error", { message: "canceled" }), ev(2, "result", { is_error: true })]],
    ["user message with no round started", [userMsg(1, "go"), ev(2, "error", { message: "canceled" }), ev(3, "result", { is_error: true })]],
  ])("does not add a stop mark for %s", (_label, events) => {
    expect(buildChatItems(events, "kin").filter((i) => i.kind === "meta")).toHaveLength(0);
  });

  it("closes a silently stopped terminal canceled task once", () => {
    const items = buildChatItems(silentlyStoppedEvents(), "kin", undefined, true, "canceled");
    expect(items.some((i) => i.kind === "error")).toBe(false);
    expect(items).toMatchObject([
      { kind: "message", text: "write the plan" },
      { kind: "message", text: "here is the first half" },
      { kind: "progress", steps: [{ kind: "tool", status: "done" }] },
      { kind: "meta", label: t("chat.stoppedNote") },
    ]);
  });

  it.each([
    ["live task", () => silentlyStoppedEvents(), false, "canceled" as const, 0],
    ["succeeded task", () => silentlyStoppedEvents(), true, "succeeded" as const, 0],
    ["unknown status", () => silentlyStoppedEvents(), true, undefined, 0],
    ["already recorded stop", () => stoppedEvents(), true, "canceled" as const, 1],
  ])("produces expected stop marks when %s", (_label, makeEvents, terminal, status, expected) => {
    expect(
      buildChatItems(makeEvents(), "kin", undefined, terminal, status).filter((i) => i.kind === "meta"),
    ).toHaveLength(expected);
  });

  it("does not claim the task status for a round an interrupt already closed", () => {
    const items = buildChatItems(
      [
        userMsg(1, "write the plan"),
        ev(2, "task_started", {}),
        assistantMsg(3, "here is the first half", { partial: true, message_id: "m1", index: 0 }),
        userMsg(4, "stop, go another way", { source: "interrupt", interrupted: true }),
      ],
      "kin",
      undefined,
      true,
      "canceled",
    );
    expect(items.flatMap((i) => (i.kind === "meta" ? [i.label] : []))).toEqual([
      t("chat.interruptedNote"),
    ]);
  });

  it("keeps the running round when a queued follow-up sits above the interrupt", () => {
    const items = buildChatItems(
      [
        userMsg(1, "write the plan"),
        ev(2, "task_started", {}),
        assistantMsg(3, "here is the first half", { partial: true, message_id: "m1", index: 0 }),
        userMsg(4, "add a section", { source: "follow_up" }),
        userMsg(5, "stop, go another way", { source: "interrupt", interrupted: true }),
      ],
      "kin",
    );

    expect(
      items.map((i) => (i.kind === "meta" ? i.label : i.kind === "message" ? i.text : i.kind)),
    ).toEqual([
      "write the plan",
      "here is the first half",
      "add a section",
      t("chat.interruptedNote"),
      "stop, go another way",
    ]);
  });

  it("handles interrupt edge cases without an open round or with task_started only", () => {
    const windowStart = buildChatItems(
      [userMsg(7, "stop, go another way", { source: "interrupt", interrupted: true })],
      "kin",
    );
    expect(windowStart).toMatchObject([{ kind: "message", speaker: "user", text: "stop, go another way" }]);

    const noAnswerYet = buildChatItems(
      [userMsg(1, "go"), userMsg(2, "actually stop", { source: "interrupt", interrupted: true })],
      "kin",
    );
    expect(noAnswerYet.filter((i) => i.kind === "meta")).toHaveLength(0);

    const startedCut = buildChatItems(
      [
        userMsg(1, "go"),
        ev(2, "task_started", { speaker: "kin" }),
        userMsg(3, "actually stop", { source: "interrupt", interrupted: true }),
      ],
      "kin",
    );
    expect(startedCut).toMatchObject([
      { kind: "message", speaker: "user", text: "go" },
      { kind: "meta", label: t("chat.interruptedNote") },
      { kind: "message", speaker: "user", text: "actually stop" },
    ]);
  });

  it("keeps plan lines separate from interleaved progress, across messages, rounds, and workers", () => {
    const interNotes = notesOf(
      [
        userMsg(1, "fix the ", { speaker: "acp", partial: true, phase: "progress" }),
        planEv(2, [{ content: "read the config", status: "pending" }]),
        userMsg(3, "parser", { speaker: "acp", partial: true, phase: "progress" }),
      ],
      "acp",
    );
    expect(interNotes.map((n) => [n.key, n.text])).toEqual([
      ["note-s-1", "fix the "],
      ["plan-2", "· read the config"],
      ["note-s-3", "parser"],
    ]);

    const pushedOutEvents = [
      planEv(1, [{ content: "first", status: "in_progress" }]),
      assistantMsg(2, "one moment", { speaker: "acp", partial: false }),
      planEv(3, [
        { content: "first", status: "completed" },
        { content: "second", status: "in_progress" },
      ]),
      planEv(4, []),
    ];
    expect(notesOf(pushedOutEvents, "acp")).toMatchObject([
      { key: "plan-1", text: "计划已被 agent 撤回", status: "done" },
    ]);

    const twoRounds = planNotes([
      planEv(1, [{ content: "old plan", status: "pending" }]),
      userMsg(2, "now do something else"),
      planEv(3, [{ content: "new plan", status: "pending" }]),
    ]);
    expect(twoRounds.map((p) => p.text)).toEqual(["· old plan", "· new plan"]);

    const workerPlan = planNotes([
      planEv(1, [{ content: "host plan", status: "in_progress" }]),
      planEv(2, [{ content: "worker plan", status: "in_progress" }], {
        speaker: "worker-1",
        visibility: { user: false, task: true },
      }),
      planEv(3, [], { speaker: "worker-1" }),
    ]);
    expect(workerPlan).toMatchObject([
      { text: "▸ host plan", speaker: "acp" },
      { text: "计划已被 agent 撤回", speaker: "worker-1" },
    ]);
  });

  it("carries inline user images without exposing host paths", () => {
    const items = buildChatItems(
      [userMsg(1, "look\n\nAttached image:\n- shot.png: /Users/me/.kin/uploads/abc.png")],
      "kin",
    );
    expect(items).toMatchObject([
      {
        kind: "message",
        speaker: "user",
        text: "look\n\nAttached image: shot.png",
        images: [{ name: "shot.png", src: "/api/uploads/abc.png" }],
      },
    ]);
    expect(JSON.stringify(items)).not.toContain("/Users/");
  });

  it("starts a new round for non-blank prompts and ignores whitespace-only prompts", () => {
    const roundOf = (prompt: Payload) =>
      planNotes([
        planEv(1, [{ content: "old plan", status: "pending" }]),
        ev(2, "message", { role: "user", speaker: "user", ...prompt }),
        planEv(3, [{ content: "new plan", status: "pending" }]),
      ]).map((p) => p.text);

    expect(roundOf({ text: "**bash**\n```text\nls\n```" })).toEqual(["· old plan", "· new plan"]);
    expect(roundOf({ content: [{ type: "text", text: "keep going" }], partial: true })).toEqual([
      "· old plan",
      "· new plan",
    ]);
    expect(roundOf({ content: [{ type: "text", text: "   " }] })).toEqual(["· new plan"]);
  });

  it("keeps agent reasoning out of the answer", () => {
    const items = buildChatItems(
      [
        reasonMsg(1, "weighing the options", { speaker: "acp", partial: true, phase: "progress" }),
        toolUse(2, "read_file", "call-1", { speaker: "acp", input: { path: "/tmp/x" } }),
      ],
      "acp",
    );
    expect(items).toMatchObject([
      {
        kind: "progress",
        steps: [
          { kind: "note", text: "weighing the options" },
          { kind: "tool", name: "read_file" },
        ],
      },
    ]);
  });

  it("finalizes trailing partials when terminal, merges tool snapshots, and preserves host/worker routing", () => {
    expect(buildChatItems([ev(1, "message", { role: "assistant", speaker: "kin", text: "done", partial: true })], "kin", undefined, true))
      .toMatchObject([{ kind: "message", speaker: "kin", text: "done", partial: false }]);

    const toolEvents = [
      toolUse(1, "bash", "call-1", { input: {} }),
      toolUse(2, "bash", "call-1", { input: { command: "npm" } }),
      toolUse(3, "bash", "call-1", { input: { command: "npm test" } }),
      toolRes(4, "call-1", { name: "bash", status: "completed" }),
    ];
    expect(buildChatItems(toolEvents, "kin")).toMatchObject([
      { kind: "progress", speaker: "kin", steps: [{ kind: "tool", name: "bash", status: "done", input: { command: "npm test" }, output: "ok" }] },
    ]);

    expect(buildChatItems([
      ev(1, "message", { role: "assistant", source: "delegate", speaker: "claude-code", text: "→ worker" }),
      ev(2, "message", { role: "assistant", source: "orchestrator", speaker: "kin", text: "完成：all good" }),
    ], "kin")).toMatchObject([
      { kind: "progress", steps: [{ kind: "note", speaker: "claude-code", text: "→ worker" }] },
      { kind: "message", speaker: "kin", text: "完成：all good" },
    ]);

    expect(buildChatItems([
      ev(1, "message", { role: "assistant", source: "orchestrator", phase: "summary", speaker: "kin", text: "The workers found and fixed the root cause." }),
    ], "kin")).toMatchObject([{ kind: "message", speaker: "kin", text: "The workers found and fixed the root cause." }]);

    const workerOnly = buildChatItems([
      ev(1, "message", { role: "assistant", speaker: "worker", phase: "summary", text: "Worker completed its subtask.", visibility: { user: false, task: true } }),
    ], "kin");
    expect(workerOnly).toMatchObject([
      { kind: "progress", steps: [{ kind: "note", source: "note", speaker: "worker", text: "Worker completed its subtask." }] },
    ]);
    expect(workerOnly.some((i) => i.kind === "message")).toBe(false);
  });

  it("keeps reasoning and narration in body prose while live, and merges them into one settled card", () => {
    const events: TaskEvent[] = [
      reasonMsg(1, "Inspecting the repository.", { phase: "progress", partial: false, visibility: VIS }),
      toolUse(2, "glob", "call-1", { input: { pattern: "**/*.tsx" } }),
      toolRes(3, "call-1", { name: "glob", output: "ChatStream.tsx" }),
      assistantMsg(4, "Located the rendering path.", { phase: "progress", partial: false, visibility: VIS }),
      toolUse(5, "read", "call-2", { input: { path: "ChatStream.tsx" } }),
      toolRes(6, "call-2", { name: "read", output: "export default function ChatStream() {}" }),
      assistantMsg(7, "Fixed the rendering path.", { phase: "summary", partial: false, visibility: VIS }),
    ];

    const live = mergeProcessRuns(buildChatItems(events, "kin", undefined, false), true);
    expect(live).toMatchObject([
      { kind: "progress", steps: [{ kind: "note", source: "reasoning", text: "Inspecting the repository." }] },
      { kind: "progress", steps: [{ kind: "tool", name: "glob", status: "done" }] },
      { kind: "progress", steps: [{ kind: "note", source: "note", text: "Located the rendering path." }] },
      { kind: "progress", steps: [{ kind: "tool", name: "read", status: "done" }] },
      { kind: "message", text: "Fixed the rendering path." },
    ]);
    for (const item of live.slice(0, 4)) {
      const progress = item as ProgressItem;
      expect(progress.steps).toHaveLength(1);
      expect(progress.key).toBe(progress.steps[0].key);
    }

    expect(mergeProcessRuns(buildChatItems(events, "kin", undefined, true))).toMatchObject([
      { kind: "progress", steps: [{ kind: "note", text: "Inspecting the repository." }, { kind: "tool", name: "glob", status: "done" }, { kind: "note", text: "Located the rendering path." }, { kind: "tool", name: "read", status: "done" }] },
      { kind: "message", text: "Fixed the rendering path." },
    ]);
  });

  it("handles legacy tool dumps, partial coalescing, progress reclassification, and whitespace drops", () => {
    expect(
      buildChatItems(
        [ev(1, "message", { role: "assistant", speaker: "kin", text: "**bash**\n```text\nERROR: nope\n```" })],
        "kin",
      ),
    ).toMatchObject([
      { kind: "progress", steps: [{ kind: "tool", name: "bash", status: "error", output: "ERROR: nope" }] },
    ]);

    const coalesced = buildChatItems(
      [
        userMsg(1, "hi"),
        assistantMsg(2, "Hel", { partial: true }),
        assistantMsg(3, "lo", { partial: true }),
        assistantMsg(4, "Hello world", { partial: false }),
      ],
      "kin",
    );
    expect(coalesced).toMatchObject([
      { kind: "message", speaker: "user", text: "hi" },
      { kind: "message", speaker: "kin", text: "Hello world" },
    ]);
    expect(coalesced.some((i) => i.kind === "message" && i.partial)).toBe(false);

    expect(
      mergeProcessRuns(
        buildChatItems(
          [
            ev(1, "message", { role: "assistant", speaker: "kin", text: "I will inspect", partial: true }),
            ev(2, "message", { role: "assistant", phase: "progress", speaker: "kin", text: "I will inspect the files.", partial: false }),
            toolUse(3, "read_file", "call-1", { input: { path: "README.md" } }),
          ],
          "kin",
        ),
      ),
    ).toMatchObject([
      {
        kind: "progress",
        steps: [
          { kind: "note", text: "I will inspect the files." },
          { kind: "tool", name: "read_file" },
        ],
      },
    ]);

    expect(
      buildChatItems(
        [assistantMsg(1, "Hel", { partial: true }), assistantMsg(2, "lo", { partial: true })],
        "kin",
        undefined,
        false,
      ),
    ).toMatchObject([{ kind: "message", speaker: "kin", text: "Hello", partial: true }]);

    const blankBeforeTool = buildChatItems(
      [
        ev(1, "message", { role: "assistant", speaker: "kin", text: "\n \t", partial: true }),
        toolUse(2, "read_file", "call-1", { input: { path: "README.md" } }),
        toolRes(3, "call-1", { name: "read_file", output: "contents" }),
        ev(4, "result", { is_error: false }),
      ],
      "kin",
      undefined,
      true,
    );
    expect(blankBeforeTool.filter((i) => i.kind === "message")).toEqual([]);
    expect(blankBeforeTool).toMatchObject([
      { kind: "progress", steps: [{ kind: "tool", name: "read_file", status: "done" }] },
    ]);

    expect(
      buildChatItems(
        [
          ev(1, "message", { role: "reasoning", phase: "progress", speaker: "kin", text: "\n \t", partial: true }),
          ev(2, "result", { is_error: false }),
        ],
        "kin",
        undefined,
        true,
      ),
    ).toEqual([]);
  });

  it("finalizes previews and marks process errors, while keeping canceled or summary-settled tools done", () => {
    expect(buildChatItems([
      ev(1, "message", { role: "assistant", speaker: "kin", text: "Partial answer", partial: true }),
      ev(2, "message", { role: "reasoning", phase: "progress", speaker: "kin", text: "Checking the provider", partial: true }),
      ev(3, "error", { message: "provider failed" }),
    ], "kin")).toMatchObject([
      { kind: "message", text: "Partial answer", partial: false },
      { kind: "progress", steps: [{ kind: "note", status: "error" }] },
      { kind: "error", message: "provider failed" },
    ]);

    const reasonOnlyErr = buildChatItems([
      ev(1, "message", { role: "reasoning", phase: "progress", speaker: "kin", text: "Inspecting the provider.", partial: true }),
      ev(2, "error", { message: "provider failed" }),
    ], "kin");
    const reasonProc = reasonOnlyErr.find((i): i is ProgressItem => i.kind === "progress");
    expect(reasonProc?.steps).toMatchObject([{ kind: "note", status: "error" }]);
    expect(summarizeProgressStatus(reasonProc?.steps ?? [], false).state).toBe("failed");

    expect(buildChatItems([
      toolUse(1, "command_execution", "call-1"),
      ev(2, "message", { role: "assistant", phase: "summary", speaker: "kin", text: "Finished.", partial: false, visibility: VIS }),
      ev(3, "result", { is_error: false }),
    ], "kin", undefined, true)).toMatchObject([
      { kind: "progress", steps: [{ kind: "tool", status: "done" }] },
      { kind: "message", text: "Finished.", phase: "summary" },
    ]);

    expect(buildChatItems([
      toolUse(1, "bash", "call-1"),
      ev(2, "message", { role: "user", speaker: "user", source: "interrupt", interrupted: true, text: "Use a different approach", partial: false }),
      ev(3, "result", { is_error: true }),
    ], "kin", undefined, true)).toMatchObject([
      { kind: "progress", steps: [{ kind: "tool", status: "done" }] },
      { kind: "meta", label: t("chat.interruptedNote") },
      { kind: "message", speaker: "user", text: "Use a different approach" },
    ]);

    const interleaved = buildChatItems([
      ev(1, "message", { role: "assistant", speaker: "kin", text: "A", partial: true }),
      ev(2, "message", { role: "reasoning", phase: "progress", speaker: "kin", text: "R", partial: true }),
      ev(3, "message", { role: "assistant", speaker: "kin", text: "B", partial: true }),
      ev(4, "message", { role: "assistant", phase: "summary", speaker: "kin", text: "AB", partial: false }),
      ev(5, "result", { is_error: false }),
    ], "kin", undefined, true);
    expect(interleaved.filter((i) => i.kind === "message")).toMatchObject([{ kind: "message", text: "AB" }]);
    expect(interleaved.some((i) => i.kind === "message" && i.partial)).toBe(false);
  });

  it.each([
    ["arbitrary plugin host", "future-agent",
      [userMsg(1, "ship it"), ev(2, "message", { role: "assistant", speaker: "future-agent", text: "host reply", visibility: VIS })],
      [{ kind: "message", speaker: "user", text: "ship it" }, { kind: "message", speaker: "future-agent", text: "host reply" }]],
    ["explicit agent field", "future-agent",
      [ev(1, "message", { role: "assistant", agent: "future-agent", text: "via agent", visibility: VIS })],
      [{ kind: "message", speaker: "future-agent", text: "via agent" }]],
    ["task-only worker chatter in progress", "kin",
      [ev(1, "message", { role: "assistant", speaker: "future-agent", text: "worker scratch", visibility: { user: false, task: true } }),
        ev(2, "message", { role: "assistant", speaker: "kin", text: "host summary", visibility: VIS })],
      [{ kind: "progress", speaker: "kin", steps: [{ kind: "note", source: "note", speaker: "future-agent", text: "worker scratch" }] },
        { kind: "message", speaker: "kin", text: "host summary" }]],
    ["future-agent host with built-in worker", "future-agent",
      [ev(1, "message", { role: "assistant", source: "delegate", speaker: "claude-code", text: "→ delegated worker", visibility: { user: false, task: true } }),
        ev(2, "message", { role: "assistant", speaker: "future-agent", text: "host closes", visibility: VIS })],
      [{ kind: "progress", speaker: "future-agent", steps: [{ kind: "note", speaker: "claude-code", text: "→ delegated worker" }] },
        { kind: "message", speaker: "future-agent", text: "host closes" }]],
    ["legacy kin + worker without visibility", "kin",
      [ev(1, "message", { role: "assistant", source: "delegate", speaker: "codex", text: "legacy worker note" }),
        ev(2, "message", { role: "assistant", speaker: "kin", text: "legacy host reply" })],
      [{ kind: "progress", steps: [{ kind: "note", speaker: "codex", text: "legacy worker note" }] },
        { kind: "message", speaker: "kin", text: "legacy host reply" }]],
    ["ignores control source label as speaker", "future-agent",
      [ev(1, "message", { role: "assistant", source: "follow_up", text: "follow-up reply", visibility: VIS })],
      [{ kind: "message", speaker: "future-agent", text: "follow-up reply" }]],
  ])("projects %s", (_label, host, events, expected) => {
    expect(buildChatItems(events, host)).toMatchObject(expected);
  });

  it("keeps a worker's tool calls out of the host's chat column", () => {
    const workerMeta = { speaker: "future-agent", agent: "future-agent", source: "future-agent", execution_id: "exec-1", execution_step: 1, visibility: { user: false, task: true } };
    const items = buildChatItems([
      toolUse(1, "Bash", "b1", { tool_name: "Bash", input: { command: "pnpm build" }, ...workerMeta }),
      toolRes(2, "b1", { name: "Bash", tool_name: "Bash", output: "built", ...workerMeta }),
      ev(3, "message", { role: "assistant", speaker: "kin", text: "host answer", visibility: VIS }),
    ], "kin");
    expect(items).toMatchObject([{ kind: "message", speaker: "kin", text: "host answer" }]);
    expect(JSON.stringify(items)).not.toContain("pnpm build");
  });

  it.each(["kin", "future-agent"])("groups projected items into user and agent turns for %s", (host) => {
    const items = buildChatItems([
      ev(1, "message", { role: "user", text: "do it" }),
      ev(2, "message", { role: "assistant", speaker: host, text: "working", visibility: VIS }),
      ev(3, "approval_requested", {}),
    ], host);
    expect(groupIntoTurns(items, host)).toMatchObject([
      { kind: "user" },
      { kind: "agent", speaker: host, items: [{ kind: "message", speaker: host, text: "working" }, { kind: "meta" }] },
    ]);
  });
});

describe("mergeProcessRuns and route events", () => {
  const toolStep = (key: string, name = "bash", status: ToolStep["status"] = "done"): ToolStep => ({
    kind: "tool", key, speaker: "kin", name, summary: name, status,
  });
  const noteStep = (key: string, text: string): NoteStep => ({
    kind: "note", source: "note", key, speaker: "kin", text, status: "done",
  });
  const progress = (key: string, status: ToolStep["status"] = "done"): ProgressItem => ({
    kind: "progress", key, speaker: "kin", steps: [toolStep(`${key}-t`, "bash", status)],
  });
  const message = (
    key: string, text: string, partial = false,
  ): Extract<ChatItem, { kind: "message" }> => ({
    kind: "message", key, speaker: "kin", text, partial,
  });
  const progressWithNotes = (key: string, notes: string[]): ProgressItem => ({
    kind: "progress",
    key,
    speaker: "kin",
    steps: [
      toolStep(`${key}-t1`, "bash"),
      ...notes.map((text, i) => noteStep(`${key}-n${i}`, text)),
      toolStep(`${key}-t2`, "read"),
    ],
  });

  it("keeps notes and tools in one card, preserves single cards, and stabilizes the anchor key", () => {
    const withNotes = mergeProcessRuns([
      progressWithNotes("p1", ["Plan loaded.", "Implementing changes."]),
      message("final", "Here is the summary."),
    ]);
    expect(withNotes).toMatchObject([
      {
        kind: "progress",
        steps: [
          { kind: "tool", name: "bash" },
          { kind: "note", text: "Plan loaded." },
          { kind: "note", text: "Implementing changes." },
          { kind: "tool", name: "read" },
        ],
      },
      { kind: "message", text: "Here is the summary." },
    ]);

    const single = [progress("p1"), message("final", "done")];
    expect(mergeProcessRuns(single)).toEqual(single);

    const summary = { ...message("final", "done"), phase: "summary" };
    expect(mergeProcessRuns([progress("p1"), summary])[0]).toMatchObject({ key: "p1" });
    expect(mergeProcessRuns([progress("p1"), progress("p2"), summary])[0]).toMatchObject({ key: "p1" });
  });

  it("folds earlier narration, respects live partials, splits only the trailing run, and merges consecutive cards", () => {
    const folded = mergeProcessRuns([
      { kind: "message", key: "u1", speaker: "user", text: "hi" },
      progress("p1"),
      message("m1", "working"),
      progress("p2"),
      message("final", "done"),
    ]);
    expect(folded).toMatchObject([
      { kind: "message", speaker: "user" },
      { kind: "progress", steps: [{ kind: "tool" }, { kind: "note", text: "working" }, { kind: "tool" }] },
      { kind: "message", text: "done" },
    ]);

    const liveTrailing = mergeProcessRuns([progress("p1"), message("m1", "working"), message("live", "typing...", true)]);
    expect(liveTrailing).toMatchObject([
      { kind: "progress" },
      { key: "m1", text: "working", partial: false },
      { key: "live", partial: true },
    ]);

    const beforeAfterPartial = mergeProcessRuns([
      progress("before"),
      message("live", "still streaming", true),
      progress("after"),
      { ...message("final", "done"), phase: "summary" },
    ]);
    expect(beforeAfterPartial).toMatchObject([
      { key: "before", steps: [{ kind: "tool", key: "before-t" }] },
      { key: "live", partial: true },
      { key: "after", steps: [{ kind: "tool", key: "after-t" }] },
      { key: "final", phase: "summary" },
    ]);

    const splitTrailing = mergeProcessRuns(
      [
        progressWithNotes("p1", ["First round note."]),
        message("final", "First round answer."),
        { kind: "message", key: "u2", speaker: "user", text: "follow up" },
        progressWithNotes("p2", ["Second round note."]),
        message("live", "still working", true),
      ],
      true,
    );
    expect(splitTrailing[0]).toMatchObject({
      kind: "progress",
      key: "p1",
      steps: [{ kind: "tool" }, { kind: "note", text: "First round note." }, { kind: "tool" }],
    });
    expect((splitTrailing[0] as ProgressItem).prose).toBeUndefined();
    expect((splitTrailing[0] as ProgressItem).live).toBeUndefined();
    const liveNote = splitTrailing.find(
      (i): i is ProgressItem =>
        i.kind === "progress" && i.steps.some((s) => s.kind === "note" && s.text === "Second round note."),
    );
    const liveTool = splitTrailing.find(
      (i): i is ProgressItem => i.kind === "progress" && i.steps.some((s) => s.kind === "tool" && s.key === "p2-t1"),
    );
    expect(liveNote?.prose).toBe(true);
    expect(liveTool?.live).toBe(true);

    const consecutive = mergeProcessRuns([
      { kind: "progress", key: "a", speaker: "kin", steps: [toolStep("a-t", "bash"), noteStep("a-n", "mid note")] },
      { kind: "progress", key: "b", speaker: "kin", steps: [toolStep("b-t", "read")] },
      message("final", "done"),
    ]);
    expect(consecutive).toMatchObject([
      {
        kind: "progress",
        steps: [
          { kind: "tool", name: "bash" },
          { kind: "note", text: "mid note" },
          { kind: "tool", name: "read" },
        ],
      },
      { text: "done" },
    ]);
  });

  it.each([
    ["route_decision", { phase: "execute", provider: "prov-a", model: "a-smart-1", team: "t1" }, "rd-1", "Routing: execute → prov-a/a-smart-1 (team: t1)"],
    ["route_decision", { phase: "plan", provider: "prov-b", model: "b-fast" }, "rd-1", "Routing: plan → prov-b/b-fast"],
    [
      "route_fallback",
      { provider: "prov-b", model: "b-smart", fallback_from: { provider: "prov-a", model: "a-smart-1" } },
      "rf-1",
      "Fallback: prov-a/a-smart-1 → prov-b/b-smart",
    ],
    ["route_fallback", { provider: "prov-c", model: "c-free" }, "rf-1", "Fallback: unknown → prov-c/c-free"],
  ])("renders %s as a meta item (%s)", (type, payload, key, label) => {
    expect(buildChatItems([ev(1, type, payload)], "kin")).toMatchObject([{ kind: "meta", key, label }]);
  });

  it("route events flush the stream and do not leave a dangling progress", () => {
    const items = buildChatItems(
      [
        ev(1, "message", { role: "assistant", speaker: "kin", text: "partial", partial: true }),
        ev(2, "route_decision", { phase: "review", provider: "prov-a", model: "a-smart-1" }),
        ev(3, "message", { role: "assistant", speaker: "kin", text: "final answer", partial: false }),
      ],
      "kin",
    );
    expect(items).toMatchObject([
      { kind: "message", text: "partial" },
      { kind: "meta", key: "rd-2", label: "Routing: review → prov-a/a-smart-1" },
      { kind: "message", text: "final answer" },
    ]);
  });
});

describe("progress cues and summaries", () => {
  const tool = (key: string, name: string, status: ToolStep["status"] = "done"): ToolStep => ({
    kind: "tool", key, speaker: "kin", name, summary: status, status,
  });
  const note = (key: string, text: string, status: NoteStep["status"] = "done"): NoteStep => ({
    kind: "note", source: "note", key, speaker: "kin", text, status,
  });
  const card = (key: string, steps: ProgressItem["steps"]): ProgressItem => ({
    kind: "progress", key, speaker: "kin", steps,
  });

  it("shows generic thinking only before current round has displayable content, and marks only the latest running card", () => {
    const earlier = card("earlier", [tool("earlier-tool", "read_file")]);
    const latest = card("latest", [tool("latest-tool", "bash")]);
    expect(shouldShowGenericThinking([earlier], true)).toBe(false);
    expect(
      shouldShowGenericThinking(
        [
          { kind: "message", key: "previous", speaker: "kin", text: "previous answer" },
          { kind: "message", key: "user", speaker: "user", text: "next" },
        ],
        true,
      ),
    ).toBe(true);
    expect(shouldShowGenericThinking([], true)).toBe(true);
    expect(shouldShowGenericThinking([], false)).toBe(false);

    const items: ChatItem[] = [earlier, latest];
    expect(shouldShowGenericThinking(items, true)).toBe(false);
    expect(isProgressCardRunning(items, earlier, true)).toBe(false);
    expect(isProgressCardRunning(items, latest, true)).toBe(true);
    expect(isProgressCardRunning(items, latest, false)).toBe(false);

    const running = card("process", [tool("t", "bash", "running")]);
    expect(
      isProgressCardRunning(
        [running, { kind: "message", key: "summary", speaker: "kin", text: "Finished.", phase: "summary" }],
        running,
        true,
      ),
    ).toBe(false);
  });

  it("counts tool types and uses the latest non-empty note", () => {
    const steps: ProgressItem["steps"] = [
      tool("r1", "read_file"),
      note("n1", "Inspecting files"),
      tool("g1", "glob"),
      tool("r2", "read_file"),
      note("n2", "  Located\nrendering path.  "),
      note("n3", " \n "),
      tool("b1", "bash"),
    ];
    expect(summarizeProgressDetails(steps)).toEqual({
      toolCounts: "read × 2 · glob × 1 · shell × 1",
      latestNote: "Located rendering path.",
      noteCount: 2,
    });
  });

  it.each([
    [
      "ignores notes when classifying failed tool execution",
      [note("note", "Attempt finished."), tool("tool", "bash", "error")],
      { state: "failed", doneTools: 0, failedTools: 1, failedNotes: 0, totalTools: 1 },
    ],
    [
      "classifies mixed tool results as partially failed",
      [tool("done", "read_file", "done"), tool("failed", "bash", "error")],
      { state: "partial_failed", doneTools: 1, failedTools: 1, failedNotes: 0, totalTools: 2 },
    ],
    [
      "classifies a reasoning-only failed process as failed",
      [note("reasoning", "Provider reasoning before failure.", "error")],
      { state: "failed", doneTools: 0, failedTools: 0, failedNotes: 1, totalTools: 0 },
    ],
    [
      "counts a failed note when the card holds no tools",
      [note("ok", "Parsing."), note("bad", "The provider dropped.", "error")],
      { state: "partial_failed", failedTools: 0, failedNotes: 1 },
    ],
  ])("%s", (_label, steps, expected) => {
    expect(summarizeProgressStatus(steps, false)).toMatchObject(expected);
  });
});

describe("turn seq ranges and round evidence", () => {
  const hostToolUse = (seq: number, id: string, name: string, path: string) =>
    toolUse(seq, name, id, { tool_name: name, input: { path }, summary: `${name} ${path}`, status: "running" });
  const hostToolResult = (seq: number, id: string, name: string) =>
    toolRes(seq, id, { name, tool_name: name, summary: `${name} done`, status: "done" });
  const userTurn = (seq: number, text: string) =>
    ev(seq, "message", { role: "user", speaker: "user", text, visibility: VIS });
  const hostAnswer = (seq: number, text: string) =>
    ev(seq, "message", { role: "assistant", speaker: "kin", text, visibility: VIS });

  const threeRounds = (): TaskEvent[] => [
    userTurn(1, "fix the parser"),
    hostToolUse(2, "t1", "edit", "internal/parse.go"),
    hostToolResult(3, "t1", "edit"),
    ev(4, "raw_output", { text: "cli noise", speaker: "kin" }),
    hostAnswer(5, "parser fixed"),
    userTurn(6, "now the docs"),
    hostToolUse(7, "t2", "write", "docs/readme.md"),
    hostToolResult(8, "t2", "write"),
    userTurn(9, "and the changelog"),
    hostToolUse(10, "t3", "edit", "CHANGELOG.md"),
    hostToolResult(11, "t3", "edit"),
  ];

  it("assigns turn seq ranges and slices each turn's changed files", () => {
    const events = threeRounds();
    const turns = turnsOf(events);
    expect(turns.map((t) => [t.kind, t.fromSeq, t.toSeq])).toEqual([
      ["user", 1, 1],
      ["agent", 2, 5],
      ["user", 6, 6],
      ["agent", 7, 8],
      ["user", 9, 9],
      ["agent", 10, 10],
    ]);

    const sliceOf = (turn: Turn) => events.filter((e) => e.seq >= turn.fromSeq! && e.seq <= turn.toSeq!);
    expect(extractChangedFiles(sliceOf(turns[1])).map((f) => f.path)).toEqual(["internal/parse.go"]);
    expect(extractChangedFiles(sliceOf(turns[3])).map((f) => f.path)).toEqual(["docs/readme.md"]);
    expect(extractChangedFiles(sliceOf(turns[5])).map((f) => f.path)).toEqual(["CHANGELOG.md"]);
    expect(extractChangedFiles(events).map((f) => f.path).sort()).toEqual([
      "CHANGELOG.md",
      "docs/readme.md",
      "internal/parse.go",
    ]);
  });

  it("cannot see a file a shell command wrote and reaches hidden worker writes within a round", () => {
    const bashEvents = [
      userTurn(1, "bump the version"),
      toolUse(2, "Bash", "b1", { tool_name: "Bash", input: { command: "sed -i '' 's/1/2/' a.go" } }),
      hostToolResult(3, "b1", "Bash"),
    ];
    const bashTurns = turnsOf(bashEvents);
    expect(extractChangedFiles(bashEvents.filter((e) => e.seq >= bashTurns[1].fromSeq! && e.seq <= bashTurns[1].toSeq!))).toEqual([]);

    const workerMeta = {
      speaker: "codex", agent: "codex", source: "codex", execution_id: "exec-1", execution_step: 1,
      visibility: { user: false, task: true },
    };
    const delegated = [
      userTurn(1, "delegate the docs"),
      toolUse(2, "write", "w1", { tool_name: "write", input: { path: "docs/api.md" }, ...workerMeta }),
      toolRes(3, "w1", { name: "write", tool_name: "write", ...workerMeta }),
      hostAnswer(4, "docs delegated"),
    ];
    const turns = turnsOf(delegated);
    expect(JSON.stringify(buildChatItems(delegated, "kin"))).not.toContain("docs/api.md");
    expect(turns.map((t) => t.kind)).toEqual(["user", "agent"]);
    const from = turns[0].fromSeq!;
    const to = Math.max(...turns.map((t) => t.toSeq ?? 0));
    expect(extractChangedFiles(delegated.filter((e) => e.seq >= from && e.seq <= to)).map((f) => f.path)).toEqual([
      "docs/api.md",
    ]);
  });

  it("leaves turns without seqs un-ranged and anchors steps at their opening event", () => {
    const noSeq = turnsOf([ev(1, "message", { role: "assistant", speaker: "kin", text: "thinking", partial: true, visibility: VIS })]);
    expect(noSeq).toHaveLength(1);
    expect(noSeq[0].fromSeq).toBeUndefined();
    expect(noSeq[0].toSeq).toBeUndefined();

    const progress = buildChatItems(threeRounds(), "kin").find((i): i is ProgressItem => i.kind === "progress")!;
    expect(chatItemSeqRange(progress)).toEqual({ from: 2, to: 2 });
    expect(chatItemSeqRange({ kind: "error", key: "e", message: "boom" })).toBeNull();
    expect(chatItemSeqRange({ kind: "meta", key: "m", label: "note" })).toBeNull();
  });

  it("groups echoed prompts, open asks, answers, failures, and leading agent turns into rounds", () => {
    const echoedPrompt = (): TaskEvent[] => [
      ev(1, "message", { role: "user", speaker: "user", text: "rename the field", partial: true, visibility: VIS }),
      ev(2, "message", { role: "user", speaker: "user", text: ", and the docs", partial: true, visibility: VIS }),
      hostToolUse(3, "t1", "edit", "a.go"),
      userTurn(4, "rename the field, and the docs"),
      hostToolResult(5, "t1", "edit"),
      hostAnswer(6, "renamed"),
    ];
    const echoed = echoedPrompt();
    const echoedTurns = turnsOf(echoed);
    expect(echoedTurns.map((t) => [t.kind, t.fromSeq, t.toSeq])).toEqual([
      ["user", undefined, undefined],
      ["agent", 3, 3],
      ["user", 4, 5],
      ["agent", 6, 6],
    ]);
    const echoedRounds = roundsOf(echoedTurns);
    expect(echoedRounds).toHaveLength(1);
    expect(echoedRounds[0].user).toBe(echoedTurns[0]);
    expect([echoedRounds[0].fromSeq, echoedRounds[0].toSeq]).toEqual([3, 6]);
    const slicePaths = (from: number, to: number) =>
      extractChangedFiles(echoed.filter((e) => e.seq >= from && e.seq <= to)).map((f) => f.path);
    expect(slicePaths(3, 6)).toEqual(["a.go"]);
    expect(slicePaths(4, 6)).toEqual([]);

    const openAsks = roundsOf(
      turnsOf([
        userTurn(1, "fix the parser"),
        userTurn(2, "and the changelog"),
        hostToolUse(3, "t1", "edit", "internal/parse.go"),
        hostToolResult(4, "t1", "edit"),
        hostAnswer(5, "both done"),
      ]),
    );
    expect(openAsks).toHaveLength(1);
    expect([openAsks[0].fromSeq, openAsks[0].toSeq]).toEqual([1, 5]);

    const answered = roundsOf(
      turnsOf([
        userTurn(1, "fix the parser"),
        hostToolUse(2, "t1", "edit", "internal/parse.go"),
        hostAnswer(3, "parser fixed"),
        userTurn(4, "now the docs"),
        hostToolUse(5, "t2", "write", "docs/readme.md"),
        hostAnswer(6, "docs written"),
      ]),
    );
    expect(answered.map((r) => [r.user.fromSeq, r.fromSeq, r.toSeq])).toEqual([
      [1, 1, 3],
      [4, 4, 6],
    ]);

    const failedEnded = roundsOf(
      turnsOf([
        userTurn(1, "deploy it"),
        hostToolUse(2, "t1", "bash", "scripts/deploy.sh"),
        ev(3, "error", { message: "deploy.sh exited 1" }),
        userTurn(4, "then fix the parser"),
        hostToolUse(5, "t2", "edit", "internal/parse.go"),
        hostAnswer(6, "parser fixed"),
      ]),
    );
    expect(failedEnded.map((r) => [r.user.fromSeq, r.fromSeq, r.toSeq])).toEqual([
      [1, 1, 3],
      [4, 4, 6],
    ]);

    const recoveredError = roundsOf(
      turnsOf([userTurn(1, "fix the parser"), ev(2, "error", { message: "failed" }), hostAnswer(3, "fixed")]),
    );
    expect(recoveredError).toHaveLength(1);
    expect([recoveredError[0].fromSeq, recoveredError[0].toSeq]).toEqual([1, 3]);

    const midWorkError = roundsOf(
      turnsOf([
        userTurn(1, "fix the parser"),
        hostToolUse(2, "t1", "edit", "internal/parse.go"),
        ev(3, "error", { message: "tool failed" }),
        hostToolUse(4, "t2", "edit", "internal/parse.go"),
        userTurn(5, "and the changelog"),
        hostAnswer(6, "both done"),
      ]),
    );
    expect(midWorkError).toHaveLength(1);
    expect(midWorkError[0].turns.map((t) => t.kind)).toEqual(["user", "agent", "user", "agent"]);
    expect([midWorkError[0].fromSeq, midWorkError[0].toSeq]).toEqual([1, 6]);

    const preAskTurns = turnsOf([
      hostToolUse(1, "t1", "edit", "a.go"),
      hostAnswer(2, "carrying on"),
      userTurn(3, "next thing"),
      hostAnswer(4, "done"),
    ]);
    expect(preAskTurns.map((t) => t.kind)).toEqual(["agent", "user", "agent"]);
    const afterPreAsk = roundsOf(preAskTurns);
    expect(afterPreAsk).toHaveLength(1);
    expect(afterPreAsk[0].user).toBe(preAskTurns[1]);
    expect([afterPreAsk[0].fromSeq, afterPreAsk[0].toSeq]).toEqual([3, 4]);
  });

  it("maps round evidence to answering turns, prefers round_changed, and omits empty/read-only/seq-less rounds", () => {
    const events = threeRounds();
    const turns = turnsOf(events);
    expect(
      turns.map((turn) => roundEvidenceByTurn(events, turns).get(turn)?.files.map((f) => f.path) ?? null),
    ).toEqual([null, ["internal/parse.go"], null, null, null, ["CHANGELOG.md", "docs/readme.md"]]);

    const recorded: TaskEvent[] = [
      userTurn(1, "rename the constant"),
      hostToolUse(2, "t1", "edit", "internal/parse.go"),
      hostToolResult(3, "t1", "edit"),
      hostAnswer(5, "renamed"),
      userTurn(6, "next"),
      ev(7, "round_changed", {
        from_seq: 1,
        to_seq: 5,
        total: 2,
        files: [
          { path: "internal/parse.go", status: "modified", additions: 3, deletions: 1 },
          { path: "internal/sed.go", status: "modified", additions: 1, deletions: 1 },
        ],
      }),
    ];
    const evidence = [...roundEvidenceByTurn(recorded, turnsOf(recorded)).values()];
    expect(evidence).toHaveLength(1);
    expect(evidence[0]!.source).toBe("workspace");
    expect(evidence[0]!.files.map((f) => f.path).sort()).toEqual(["internal/parse.go", "internal/sed.go"]);

    const emptyRecorded = [
      userTurn(1, "try something"),
      hostToolUse(2, "t1", "write", "internal/parse.go"),
      hostToolResult(3, "t1", "write"),
      userTurn(6, "never mind"),
      ev(7, "round_changed", { from_seq: 1, to_seq: 5, total: 0, files: [] }),
    ];
    expect(roundEvidenceByTurn(emptyRecorded, turnsOf(emptyRecorded)).size).toBe(0);

    const readOnly = [userTurn(1, "what?"), hostToolUse(2, "r1", "read", "internal/parse.go"), hostToolResult(3, "r1", "read"), hostAnswer(4, "it parses")];
    expect(roundEvidenceByTurn(readOnly, turnsOf(readOnly)).size).toBe(0);

    const seqLess: Turn[] = [
      { kind: "user", item: { kind: "message", key: "u1", speaker: "user", text: "do it", partial: false } },
    ];
    expect(roundEvidenceByTurn([hostToolUse(1, "t1", "write", "src/a.ts")], seqLess).size).toBe(0);
  });
});

describe("pending anchors", () => {
  const asked = [
    ev(1, "message", { role: "user", text: "go" }),
    ev(2, "approval_requested", { approval_id: "ap-1", kind: "exec", payload: {} }),
    ev(3, "user_question_requested", { question_id: "uq-1", payload: {} }),
    ev(4, "message", { role: "assistant", text: "done" }),
  ];

  it("anchors approvals and questions in place without splitting the turn", () => {
    const items = buildChatItems(asked, "kin");
    const metas = items.filter((i) => i.kind === "meta");
    expect(metas.map((i) => i.pending)).toEqual([
      { kind: "approval", id: "ap-1" },
      { kind: "question", id: "uq-1" },
    ]);
    expect(metas.map((i) => i.key)).toEqual(["ar-2", "uq-3"]);

    const seqs = pendingRefSeqs(asked);
    expect(seqs.get("ap-1")).toBe(2);
    expect(seqs.get("uq-1")).toBe(3);

    expect(turnsOf(asked).map((t) => [t.kind, t.fromSeq, t.toSeq])).toEqual([
      ["user", 1, 3],
      ["standalone", undefined, undefined],
      ["standalone", undefined, undefined],
      ["agent", 4, 4],
    ]);

    const anonymous = [ev(1, "approval_requested", { kind: "exec" })];
    expect(buildChatItems(anonymous, "kin")).toEqual([{ kind: "meta", key: "ar-1", label: expect.any(String) }]);
    expect(pendingRefSeqs(anonymous).size).toBe(0);
  });
});

describe("note sources", () => {
  it.each<[Payload, NoteStep["source"]]>([
    [{ role: "reasoning" }, "reasoning"],
    [{ phase: "plan" }, "plan"],
    [{ role: "assistant", phase: "progress" }, "note"],
    [{}, "note"],
    [{ role: "reasoning", phase: "plan" }, "reasoning"],
    [{ sidechain: true, role: "assistant", phase: "progress" }, "subagent"],
    [{ sidechain: true, role: "reasoning" }, "subagent"],
  ])("classifies noteSourceOf(%j) as %s", (payload, expected) => {
    expect(noteSourceOf(payload)).toBe(expected);
  });

  it("labels every source that has a voice of its own in both locales", () => {
    expect((["reasoning", "plan", "note", "subagent"] as const).map(noteLabelKey)).toEqual([
      "chat.progress.thinking",
      "chat.progress.plan",
      null,
      "chat.progress.subagent",
    ]);
    withLocale("en", () => {
      for (const source of ["reasoning", "plan", "subagent"] as const) {
        const key = noteLabelKey(source)!;
        expect(t(key)).not.toBe(key);
        setLocale("zh");
        expect(t(key)).not.toBe(key);
        setLocale("en");
      }
    });
  });

  it("tracks reasoning, plan, worker narration, and subagent note sources across events", () => {
    const streamed = notesOf([reasonMsg(1, "checking", { partial: true, message_id: "m1", index: 0 })]);
    expect(streamed.map((n) => [n.source, n.text])).toEqual([["reasoning", "checking"]]);

    const settled = notesOf([
      reasonMsg(1, "checking", { partial: true, message_id: "m1", index: 0 }),
      reasonMsg(2, "checking who calls this", { partial: false, message_id: "m1", index: 0 }),
    ]);
    expect(settled.map((n) => [n.source, n.text])).toEqual([["reasoning", "checking who calls this"]]);

    const withTool = notesOf([
      reasonMsg(1, "reading the parser first", { partial: true, message_id: "m1", index: 0 }),
      toolUse(2, "read", "t1", { tool_name: "read", input: { path: "internal/parse.go" } }),
    ]);
    expect(withTool.map((n) => [n.source, n.text])).toEqual([["reasoning", "reading the parser first"]]);

    expect(
      notesOf([ev(1, "plan", { speaker: "kin", entries: [{ content: "read", status: "in_progress" }] })]).map(
        (s) => s.source,
      ),
    ).toEqual(["plan"]);
    expect(notesOf([assistantMsg(1, "1. read", { phase: "plan" })]).map((n) => n.source)).toEqual(["plan"]);

    expect(
      notesOf([
        assistantMsg(1, "The script rsyncs.", { phase: "progress" }),
        assistantMsg(2, "I can take smoke.", {
          speaker: "claude-code",
          agent: "claude-code",
          model: "claude-sonnet-5-5",
          visibility: { user: false, task: true },
        }),
      ]).map((n) => [n.source, n.speaker]),
    ).toEqual([
      ["note", "kin"],
      ["note", "claude-code"],
    ]);

    expect(
      notesOf([
        assistantMsg(1, "checking the caller", { phase: "progress", sidechain: true }),
        assistantMsg(2, "the caller passes nil", { phase: "progress", sidechain: true }),
      ]).map((n) => [n.source, n.text]),
    ).toEqual([
      ["subagent", "checking the caller"],
      ["subagent", "the caller passes nil"],
    ]);
  });

  it.each([
    ["codex", "gpt-5", "claude-code", true],
    ["claude-code", undefined, "claude-code", false],
    ["kin", undefined, "claude-code", false],
    ["orchestrator", undefined, "claude-code", false],
    ["kin", undefined, "kin", false],
  ])("noteNeedsAttribution(%s, %s, host=%s) === %s", (speaker, model, host, expected) => {
    const step: NoteStep = { kind: "note", key: "n", speaker, model, text: "…", status: "done", source: "note" };
    expect(noteNeedsAttribution(step, host)).toBe(expected);
  });
});

describe("subagent tool calls and nameless updates", () => {
  it("nests child calls, counts them in status totals, and keeps orphans/self-parents top-level", () => {
    const nested = toolsOf([
      ev(1, "tool_use", { name: "task", tool_use_id: "parent", speaker: "kin" }),
      ev(2, "tool_use", { name: "read", tool_use_id: "child", speaker: "kin", sidechain: true, parent_tool_use_id: "parent" }),
      ev(3, "tool_result", { tool_use_id: "child", speaker: "kin", ok: true, output: "contents" }),
    ]);
    expect(nested.map((s) => s.key)).toEqual(["tool-parent"]);
    expect((nested[0].children ?? []).map((c) => [c.key, c.sidechain, c.status])).toEqual([["tool-child", true, "done"]]);
    expect(progressRows(nested).map((r) => [r.step.key, r.depth, r.index])).toEqual([
      ["tool-parent", 0, 1],
      ["tool-child", 1, 0],
    ]);

    const counted = toolsOf([
      ev(1, "tool_use", { name: "task", tool_use_id: "parent", speaker: "kin" }),
      ev(2, "tool_use", { name: "bash", tool_use_id: "child", speaker: "kin", sidechain: true, parent_tool_use_id: "parent" }),
      ev(3, "tool_result", { tool_use_id: "parent", speaker: "kin", ok: true }),
      ev(4, "tool_result", { tool_use_id: "child", speaker: "kin", ok: false, output: "boom" }),
    ]);
    expect(summarizeProgressStatus(counted, false)).toMatchObject({
      state: "partial_failed",
      doneTools: 1,
      failedTools: 1,
      totalTools: 2,
    });

    expect(
      toolsOf([
        ev(1, "tool_use", { name: "read", tool_use_id: "orphan", speaker: "kin", sidechain: true, parent_tool_use_id: "missing" }),
      ]).map((s) => [s.key, s.sidechain]),
    ).toEqual([["tool-orphan", true]]);

    const selfParent = toolsOf([
      ev(1, "tool_use", { name: "read", tool_use_id: "self", speaker: "kin", sidechain: true, parent_tool_use_id: "self" }),
    ]);
    expect(selfParent.map((s) => s.key)).toEqual(["tool-self"]);
    expect(selfParent[0].children).toBeUndefined();
    expect(progressRows(selfParent).map((r) => r.step.key)).toEqual(["tool-self"]);
  });

  it("keeps the name and summary a nameless tool update opened with", () => {
    const top = toolsOf([
      ev(1, "tool_use", { name: "Read", summary: "Read /tmp/marker.txt", tool_use_id: "t1", speaker: "kin" }),
      ev(2, "tool_use", { tool_use_id: "t1", speaker: "kin" }),
    ]);
    expect(top.map((s) => [s.name, s.summary])).toEqual([["Read", "Read /tmp/marker.txt"]]);
  });
});

describe("process timing and discard reports", () => {
  const call = (seq: number, ts: number, id = "call-1") =>
    ev(seq, "tool_use", { speaker: "kin", tool_use_id: id, name: "bash" }, ts);
  const res = (seq: number, ts: number, id = "call-1") =>
    ev(seq, "tool_result", { speaker: "kin", tool_use_id: id, name: "bash", output: "ok", ok: true }, ts);

  it("carries elapsed time on tools, progress runs, status-only updates, and merged settled cards", () => {
    expect(toolsOf([call(1, 1_000_000), res(2, 1_002_500)])[0].durationMs).toBe(2500);
    expect(
      toolsOf([
        call(1, 1_000),
        ev(2, "tool_use", { speaker: "kin", tool_use_id: "call-1" }, 3_000),
        res(3, 4_000),
      ])[0].durationMs,
    ).toBe(3000);

    const run = buildChatItems([call(1, 1_000), res(2, 4_000)], "kin").find(
      (i): i is ProgressItem => i.kind === "progress",
    );
    expect(run?.durationMs).toBe(3000);

    const settled = mergeProcessRuns(
      buildChatItems(
        [
          call(1, 1_000, "call-1"),
          res(2, 2_000, "call-1"),
          ev(3, "message", { role: "assistant", speaker: "kin", content: [{ type: "text", text: "Halfway." }] }, 3_000),
          call(4, 4_000, "call-2"),
          res(5, 6_000, "call-2"),
          ev(6, "message", { role: "assistant", speaker: "kin", content: [{ type: "text", text: "Done." }] }, 7_000),
        ],
        "kin",
        undefined,
        true,
      ),
    );
    expect(settled.find((i): i is ProgressItem => i.kind === "progress")?.durationMs).toBe(5000);
  });

  it.each([
    ["running tool", () => toolsOf([call(1, 1_000_000)])[0].durationMs],
    ["tool whose result predates its call", () => toolsOf([call(1, 2_000), res(2, 1_000)])[0].durationMs],
    [
      "unstamped run",
      () => buildChatItems([call(1, 0), res(2, 0)], "kin").find((i): i is ProgressItem => i.kind === "progress")?.durationMs,
    ],
    [
      "single stamped run",
      () => buildChatItems([call(1, 1_000)], "kin").find((i): i is ProgressItem => i.kind === "progress")?.durationMs,
    ],
    [
      "merged single stamped card",
      () => mergeProcessRuns(buildChatItems([call(1, 1_000)], "kin", undefined, true)).find((i): i is ProgressItem => i.kind === "progress")?.durationMs,
    ],
  ])("omits duration for %s", (_label, getDuration) => {
    expect(getDuration()).toBeUndefined();
  });

  it("projects queued-prompt discard errors as localized meta rows, leaving ordinary errors alone", () => {
    const items = buildChatItems([
      userMsg(1, "queued"),
      ev(2, "error", { message: "1 queued prompt(s) discarded with the canceled task", count: 1 }),
    ]);
    expect(items.find((i) => i.kind === "meta")).toMatchObject({ kind: "meta", label: t("chat.discardedPrompt") });

    withLocale("zh", () => {
      const zhItems = buildChatItems([
        userMsg(1, "排队"),
        ev(2, "error", { message: "1 queued prompt(s) discarded with the canceled task", count: 1 }),
        ev(3, "error", { message: "3 queued prompt(s) discarded with the canceled task", count: 3 }),
      ]);
      expect(zhItems).toMatchObject([
        { kind: "message" },
        { kind: "meta", label: "已丢弃 1 条排队消息" },
        { kind: "meta", label: "已丢弃 3 条排队消息" },
      ]);
      expect(zhItems.some((i) => i.kind === "error")).toBe(false);
    });

    expect(buildChatItems([ev(1, "error", { message: "boom", count: 2 })])).toMatchObject([
      { kind: "error", message: "boom" },
    ]);
  });
});

describe("context compaction", () => {
  const SUMMARY_FIRST = "The messages after this summary are the most recent messages from before compaction, kept verbatim.";
  const SUMMARY_LAST = "Everything before that was folded into the summary above.";
  const SUMMARY = `${SUMMARY_FIRST} ${SUMMARY_LAST}`;
  const cmpChunk = (seq: number, text: string, id?: string) =>
    assistantMsg(seq, text, { phase: "compaction", partial: true, visibility: VIS, ...(id ? { compaction_id: id } : {}) });
  const cmpFinal = (seq: number, text: string) =>
    assistantMsg(seq, text, { phase: "compaction", partial: false, visibility: VIS });
  const cmpNotice = (seq: number, extra: Payload = {}) =>
    ev(seq, "notice", { speaker: "acp", severity: "info", title: "context compacted", message: "", ...extra });
  const cmpUpdate = (seq: number, id: string, status: "in_progress" | "completed" | "failed" | "cancelled", summary = "") =>
    cmpNotice(seq, { severity: status === "failed" ? "error" : "info", message: summary, code: "context_compacted", compaction_id: id, status });
  const compactions = (items: ChatItem[]) => items.filter((i) => i.kind === "compaction");
  const live = (events: TaskEvent[]) => buildChatItems(events, "kin", undefined, false);

  it("folds compaction into one quiet item outside answers and progress cards", () => {
    const items = buildChatItems([
      userMsg(1, "please fix the parser"),
      toolUse(2, "bash", "call-1", { input: { command: "ls" } }),
      toolRes(3, "call-1", { name: "bash", output: "a.ts" }),
      cmpChunk(4, "The messages after this summary "),
      cmpChunk(5, "are the most recent messages before compaction."),
      cmpFinal(6, SUMMARY),
      assistantMsg(7, "Fixed the parser.", { partial: false, visibility: VIS }),
    ], "kin");
    expect(compactions(items)).toMatchObject([{ text: SUMMARY, partial: false }]);
    expect(items.some((i) => i.kind === "message" && i.phase === "compaction")).toBe(false);

    const merged = mergeProcessRuns(items, true);
    expect(merged.find((i) => i.kind === "message" && i.text === "Fixed the parser.")).toBeTruthy();
    expect(compactions(merged)).toHaveLength(1);
    for (const item of merged) {
      if (item.kind !== "progress") continue;
      for (const step of item.steps) expect(step.kind === "note" ? step.text : "").not.toContain(SUMMARY_FIRST);
    }
  });

  it("aggregates streaming chunks, folds legacy notices, and settles with the turn", () => {
    const streaming = live([userMsg(1, "go"), cmpChunk(2, "The messages after "), cmpChunk(3, "this summary")]);
    expect(compactions(streaming)).toMatchObject([{ text: "The messages after this summary", partial: true }]);
    expect(shouldShowGenericThinking(streaming, true)).toBe(false);

    const settledByFinal = live([userMsg(1, "go"), cmpChunk(2, "The messages after "), cmpChunk(3, "this summary"), cmpFinal(4, SUMMARY)]);
    expect(compactions(settledByFinal)).toMatchObject([{ text: SUMMARY, partial: false }]);
    expect(shouldShowGenericThinking(settledByFinal, true)).toBe(true);

    const withNotices = buildChatItems([
      userMsg(1, "go"), cmpNotice(2), cmpChunk(3, SUMMARY_FIRST), cmpNotice(4), cmpFinal(5, SUMMARY), cmpNotice(6),
      assistantMsg(7, "Fixed.", { partial: false, visibility: VIS }),
    ], "kin");
    expect(compactions(withNotices)).toMatchObject([{ text: SUMMARY, partial: false }]);
    expect(withNotices.some((i) => i.kind === "meta")).toBe(false);

    const noticeOnly = buildChatItems([userMsg(1, "go"), cmpNotice(2)], "kin");
    expect(compactions(noticeOnly)).toMatchObject([{ text: "", partial: true }]);
    expect(noticeOnly.some((i) => i.kind === "message" && i.speaker !== "user")).toBe(false);
    expect(compactions(live([userMsg(1, "go"), cmpNotice(2), ev(3, "result", { is_error: false })]))).toMatchObject([{ text: "", partial: false }]);
    expect(compactions(live([userMsg(1, "go"), cmpChunk(2, SUMMARY_FIRST), ev(3, "result", { is_error: false })]))).toMatchObject([{ text: SUMMARY_FIRST, partial: false }]);
  });

  it("handles compaction updates by id, one-shot summaries, large boundaries, and failures", () => {
    const lifecycle = buildChatItems([
      userMsg(1, "go"), cmpUpdate(2, "cmp-1", "in_progress"), cmpChunk(3, SUMMARY_FIRST, "cmp-1"),
      cmpUpdate(4, "cmp-1", "completed", SUMMARY), assistantMsg(5, "Fixed.", { partial: false, visibility: VIS }),
    ], "kin");
    expect(compactions(lifecycle)).toMatchObject([{ text: SUMMARY, partial: false, key: "compaction-cmp-1" }]);
    expect(lifecycle.some((i) => i.kind === "meta")).toBe(false);

    expect(compactions(live([userMsg(1, "go"), cmpUpdate(2, "cmp-1", "in_progress")]))).toMatchObject([{ text: "", partial: true }]);
    expect(compactions(buildChatItems([userMsg(1, "go"), cmpUpdate(2, "cmp-1", "completed", SUMMARY)], "kin"))).toMatchObject([{ text: SUMMARY, partial: false }]);

    const large = `This session is being continued from a previous conversation that ran out of context.\n\n${"A line of the folded summary.\n".repeat(699)}The last line of the folded summary.`;
    const boundary = buildChatItems([
      userMsg(1, "go"), cmpNotice(2, { code: "context_compacted", status: "in_progress" }),
      cmpNotice(3, { code: "context_compacted", status: "completed", message: large, compaction_id: "uuid-compact-1" }),
      assistantMsg(4, "Fixed.", { partial: false, visibility: VIS }),
    ], "kin");
    expect(compactions(boundary)).toMatchObject([{ text: large, partial: false }]);
    expect(boundary.some((i) => i.kind === "message" && i.text.includes("This session is being continued"))).toBe(false);

    const failed = buildChatItems([userMsg(1, "go"), cmpUpdate(2, "cmp-1", "in_progress"), cmpUpdate(3, "cmp-1", "failed", "the agent refused")], "kin");
    expect(compactions(failed)).toHaveLength(0);
    const failedMeta = failed.find((i) => i.kind === "meta");
    expect(failedMeta?.kind === "meta" ? failedMeta.label : "").toContain(t("chat.compaction.failed"));
    expect(failedMeta?.kind === "meta" ? failedMeta.label : "").toContain("the agent refused");

    const cancelled = buildChatItems([userMsg(1, "go"), cmpUpdate(2, "cmp-2", "cancelled")], "kin");
    expect(compactions(cancelled)).toHaveLength(0);
    expect(cancelled.filter((i) => i.kind === "meta")).toMatchObject([{ kind: "meta", label: t("chat.compaction.cancelled") }]);
  });

  it("keeps distinct compactions separate across results and distinct compaction ids", () => {
    const first = "The first summary of the work so far.";
    const second = "The second summary, after more work happened.";
    expect(compactions(buildChatItems([
      userMsg(1, "go"), cmpChunk(2, first.slice(0, 10)), cmpFinal(3, first),
      ev(4, "result", { is_error: false }), cmpChunk(5, second.slice(0, 10)), cmpFinal(6, second),
    ], "kin"))).toMatchObject([{ text: first, partial: false }, { text: second, partial: false }]);

    expect(compactions(live([userMsg(1, "go"), cmpUpdate(2, "cmp-a", "in_progress"), cmpUpdate(3, "cmp-b", "completed", second)])))
      .toMatchObject([{ key: "compaction-cmp-a", text: "", partial: true }, { key: "compaction-cmp-b", text: second, partial: false }]);
  });
});
