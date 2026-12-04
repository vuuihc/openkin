import { isRecord } from "../api/transport";

export type PushRoute =
  | { kind: "thread"; taskId: string; focus?: { approvalId?: string; questionId?: string } }
  | { kind: "list" }
  | { kind: "ignore"; reason: string };

export type PushContext = { pairedOrigin: string | null; seen: (key: string) => boolean };
type Kin = { kind: string; id: string; url: string };
type TrustedLink = { taskId: string | null; focus: string | null };

function readKin(payload: unknown): Kin | null {
  if (!isRecord(payload) || !isRecord(payload.kin)) return null;
  const { kind, id, url } = payload.kin;
  if (typeof kind !== "string" || kind === "") return null;
  if (id !== undefined && typeof id !== "string") return null;
  if (url !== undefined && typeof url !== "string") return null;
  return { kind, id: id ?? "", url: url ?? "" };
}

function readLink(raw: string, pairedOrigin: string): TrustedLink | null {
  if (raw === "") return null;
  let base: URL;
  try {
    base = new URL(pairedOrigin);
  } catch {
    return null;
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    if (!raw.startsWith("/") || raw.startsWith("//")) return null;
    try {
      url = new URL(`${base.origin}${raw}`);
    } catch {
      return null;
    }
  }
  if (url.origin !== base.origin) return null;
  const match = /\/tasks\/([^/]+)\/?$/.exec(url.pathname);
  let taskId: string | null = null;
  if (match) {
    try {
      const decoded = decodeURIComponent(match[1]);
      taskId = decoded === "" ? null : decoded;
    } catch {
      taskId = null;
    }
  }
  const focus = url.searchParams.get("focus");
  return { taskId, focus: focus === null || focus === "" ? null : focus };
}

export function routeForPush(payload: unknown, ctx: PushContext): PushRoute {
  if (ctx.pairedOrigin === null) return { kind: "ignore", reason: "unpaired" };
  const kin = readKin(payload);
  if (kin === null) return { kind: "list" };
  if (kin.id !== "" && ctx.seen(`${kin.kind}:${kin.id}`)) return { kind: "ignore", reason: "duplicate" };

  const link = readLink(kin.url, ctx.pairedOrigin);
  switch (kin.kind) {
    case "approval":
    case "question": {
      if (link === null || link.taskId === null) return { kind: "list" };
      const focusId = kin.id !== "" ? kin.id : link.focus;
      if (focusId === null) return { kind: "thread", taskId: link.taskId };
      return {
        kind: "thread",
        taskId: link.taskId,
        focus: kin.kind === "approval" ? { approvalId: focusId } : { questionId: focusId },
      };
    }
    case "task":
    case "quota": {
      const taskId = kin.id !== "" ? kin.id : (link?.taskId ?? "");
      return taskId === "" ? { kind: "list" } : { kind: "thread", taskId };
    }
    case "worker":
    case "routine": {
      const taskId = link?.taskId ?? "";
      return taskId === "" ? { kind: "list" } : { kind: "thread", taskId };
    }
    default:
      return { kind: "list" };
  }
}

export function toHref(route: PushRoute): string | null {
  if (route.kind === "ignore") return null;
  if (route.kind === "list") return "/list";
  const focus = route.focus?.approvalId ?? route.focus?.questionId;
  const base = `/thread/${encodeURIComponent(route.taskId)}`;
  return focus ? `${base}?focus=${encodeURIComponent(focus)}` : base;
}
