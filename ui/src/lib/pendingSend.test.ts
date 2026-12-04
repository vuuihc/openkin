import { describe, expect, it } from "vitest";
import type { TaskEvent } from "../api/client";
import { pendingSend, settlePendingSendList, settlePendingSends, userMessageText } from "./pendingSend";

const msg = (seq: number, role: "user" | "assistant", text: string): TaskEvent => ({
  task_id: "t1",
  event_epoch: 0,
  seq,
  ts: seq,
  type: "message",
  payload: { role, speaker: role === "user" ? "user" : "kin", content: [{ type: "text", text }] },
});

describe("pendingSend & userMessageText", () => {
  it("builds pendingSend from high-water mark and strips attachment paths consistently with userMessageText", () => {
    const send = pendingSend("hello", [msg(3, "user", "earlier"), msg(4, "assistant", "done")]);
    expect(send).toMatchObject({ startSeq: 4, text: "hello" });

    expect(pendingSend("look\n\nAttached file:\n- notes.txt: /Users/me/secret/notes.txt", []).text).toBe(
      "look\n\nAttached file: notes.txt",
    );

    const rawImg = "look\n\nAttached image:\n- shot.png: /Users/me/.kin/uploads/abc.png";
    const imgSend = pendingSend(rawImg, []);
    expect(imgSend.text).toBe("look\n\nAttached image: shot.png");
    expect(imgSend.images).toEqual([{ name: "shot.png", src: "/api/uploads/abc.png" }]);
    expect(userMessageText(msg(1, "user", rawImg))).toBe(imgSend.text);
  });

  it("extracts user message text from content blocks or plain text and ignores assistant/non-message events", () => {
    expect(userMessageText(msg(1, "user", "hello"))).toBe("hello");
    expect(userMessageText({ task_id: "t1", event_epoch: 0, seq: 1, ts: 1, type: "message", payload: { role: "user", text: "plain" } })).toBe("plain");
    expect(userMessageText(msg(1, "assistant", "hi"))).toBeNull();
    expect(userMessageText({ task_id: "t1", event_epoch: 0, seq: 1, ts: 1, type: "tool_call", payload: { role: "user", speaker: "user", text: "nope" } })).toBeNull();
  });
});

describe("settling pending sends", () => {
  it("settles matching sends 1-for-1 after startSeq and preserves list identity when nothing settles", () => {
    const older = [msg(1, "user", "hello"), msg(2, "assistant", "answered")];
    const sendAfter = pendingSend("hello", older);
    expect(settlePendingSends([sendAfter], older)).toEqual([sendAfter]);
    expect(settlePendingSends([sendAfter], [...older, msg(3, "user", "hello")])).toEqual([]);

    const first = pendingSend("again", []);
    const second = pendingSend("again", []);
    expect(settlePendingSends([first, second], [msg(1, "user", "again")])).toEqual([second]);
    expect(settlePendingSends([first, second], [msg(1, "user", "again"), msg(2, "user", "again")])).toEqual([]);

    const list = [pendingSend("hello", [])];
    expect(settlePendingSendList(list, [msg(1, "assistant", "hi")])).toBe(list);
    const settled = settlePendingSendList(list, [msg(1, "user", "hello")]);
    expect(settled).not.toBe(list);
    expect(settled).toEqual([]);
  });
});
