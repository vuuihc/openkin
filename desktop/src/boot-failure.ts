export type FailureReason = "rival" | "missing" | "crash" | "unknown";
export type FailureCopy = { state: string; action: string };
export type FailureLocale = "en" | "zh-Hans";

export function reasonFrom(text: string | null | undefined): FailureReason {
  const reason = (text ?? "").toLowerCase();
  if (/rival|port|address already in use|eaddrinuse|not starting a second/.test(reason)) return "rival";
  if (/missing|not found|enoent/.test(reason)) return "missing";
  if (/timeout|timed out|timedout|did not become healthy|never answered|not answering/.test(reason)) return "crash";
  return "unknown";
}

export function retryOutcomeEffect(outcome: "ready" | "resolved" | "gave-up"): "recovered" | "none" | "failed" {
  return outcome === "ready" ? "recovered" : outcome === "gave-up" ? "failed" : "none";
}

const ACTION_ZH = "重启 Kin，或在菜单栏的 Kin 菜单里点 Start daemon。";
const ACTION_EN = "Restart Kin, or choose Start daemon from the Kin menu in the menu bar.";

const STATE_ZH: Record<FailureReason, string> = {
  rival: "另一个 Kin 守护进程占用了端口。",
  missing: "这台机器上没有找到 Kin 守护进程。",
  crash: "Kin 守护进程启动后没有响应。",
  unknown: "Kin 守护进程没有启动。",
};

const STATE_EN: Record<FailureReason, string> = {
  rival: "Another Kin daemon is holding the port.",
  missing: "No Kin daemon was found on this machine.",
  crash: "The Kin daemon started but never answered.",
  unknown: "The Kin daemon did not start.",
};

export function failureLocale(locale: string | null | undefined): FailureLocale {
  return typeof locale === "string" && locale.toLowerCase().startsWith("en") ? "en" : "zh-Hans";
}

export function failureCopy(locale: string | null | undefined, reason: FailureReason): FailureCopy {
  return failureLocale(locale) === "en"
    ? { state: STATE_EN[reason], action: ACTION_EN }
    : { state: STATE_ZH[reason], action: ACTION_ZH };
}
