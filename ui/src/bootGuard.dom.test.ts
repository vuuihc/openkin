// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOT_DEADLINE_MS, RELOAD_STAMP_KEY, RELOAD_WINDOW_MS, bootVerdict, installBootGuard } from "./bootGuard";

const NOW = new Date("2026-11-20T15:00:00Z").getTime();
const splash = () => {
  document.body.innerHTML = '<div id="root"><div class="kin-boot" aria-hidden="true"><div class="kin-ios-spinner"><span class="kin-ios-spoke"></span></div></div></div>';
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  sessionStorage.clear();
  document.documentElement.lang = "zh-Hans";
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.useRealTimers();
  document.documentElement.lang = "zh-Hans";
  document.body.innerHTML = "";
  sessionStorage.clear();
});

describe("bootGuard", () => {
  it("computes bootVerdict across deadline, mount, and retry budget", () => {
    expect([
      bootVerdict({ mounted: false, elapsedMs: 0, attempts: 0 }),
      bootVerdict({ mounted: false, elapsedMs: BOOT_DEADLINE_MS - 1, attempts: 0 }),
      bootVerdict({ mounted: false, elapsedMs: BOOT_DEADLINE_MS, attempts: 0 }),
      bootVerdict({ mounted: true, elapsedMs: BOOT_DEADLINE_MS * 10, attempts: 0 }),
      bootVerdict({ mounted: false, elapsedMs: BOOT_DEADLINE_MS, attempts: 1 }),
      bootVerdict({ mounted: false, elapsedMs: BOOT_DEADLINE_MS, attempts: 2 }),
    ]).toEqual(["wait", "wait", "reload", "wait", "manual", "manual"]);
  });

  it("reloads once at deadline while splash is up, and retries again after the window expires", () => {
    splash();
    const reload = vi.fn();
    installBootGuard({ reload });
    vi.advanceTimersByTime(BOOT_DEADLINE_MS - 1);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(RELOAD_STAMP_KEY)).toBe(String(NOW + BOOT_DEADLINE_MS));
    vi.advanceTimersByTime(RELOAD_WINDOW_MS * 2);
    expect(reload).toHaveBeenCalledTimes(1);

    splash();
    sessionStorage.setItem(RELOAD_STAMP_KEY, String(NOW - RELOAD_WINDOW_MS - 1));
    const reload2 = vi.fn();
    installBootGuard({ reload: reload2 });
    vi.advanceTimersByTime(BOOT_DEADLINE_MS);
    expect(reload2).toHaveBeenCalledTimes(1);
  });

  it("offers a focusable Reload button inside the 30s window and cancels when React mounts", () => {
    splash();
    sessionStorage.setItem(RELOAD_STAMP_KEY, String(NOW - 5_000));
    const reload = vi.fn();
    installBootGuard({ reload });
    vi.advanceTimersByTime(BOOT_DEADLINE_MS);
    expect(reload).not.toHaveBeenCalled();
    const button = document.querySelector<HTMLButtonElement>(".kin-boot button");
    expect(button?.textContent).toBe("重新加载");
    expect(document.querySelector(".kin-boot")?.getAttribute("aria-hidden")).toBeNull();
    expect(document.querySelector(".kin-ios-spinner")?.getAttribute("aria-hidden")).toBe("true");
    button?.focus();
    expect(document.activeElement).toBe(button);
    button?.click();
    expect(reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(RELOAD_WINDOW_MS * 2);
    expect(document.querySelectorAll(".kin-boot button")).toHaveLength(1);
    expect(reload).toHaveBeenCalledTimes(1);

    sessionStorage.clear();
    splash();
    const reloadMount = vi.fn();
    installBootGuard({ reload: reloadMount });
    vi.advanceTimersByTime(BOOT_DEADLINE_MS / 2);
    document.querySelector("#root")?.replaceChildren();
    vi.advanceTimersByTime(BOOT_DEADLINE_MS * 3);
    expect(reloadMount).not.toHaveBeenCalled();
    expect(document.querySelector(".kin-boot")).toBeNull();
    expect(sessionStorage.getItem(RELOAD_STAMP_KEY)).toBeNull();
  });

  it.each([
    ["en", "The network is slow — reload to try again.", "Reload"],
    ["zh-Hans", "网络有点慢，请重新加载", "重新加载"],
  ])("localizes the manual reload surface for %s", (lang, note, label) => {
    document.documentElement.lang = lang;
    splash();
    sessionStorage.setItem(RELOAD_STAMP_KEY, String(NOW));
    installBootGuard({ reload: vi.fn() });
    vi.advanceTimersByTime(BOOT_DEADLINE_MS);
    expect(document.querySelector(".kin-boot-note")?.textContent).toBe(note);
    expect(document.querySelector(".kin-boot button")?.textContent).toBe(label);
  });
});
