
export type HubBootPlan = { kind: "stay" } | { kind: "navigate"; url: string };

export function hubBootPlan(input: {
  inShell: boolean;
  storedUrl: string;
  here: string;
}): HubBootPlan {
  if (!input.inShell) return { kind: "stay" };
  const stored = input.storedUrl.trim();
  if (!stored) return { kind: "stay" };

  let here: URL;
  let target: URL;
  try {
    here = new URL(input.here);
    target = new URL(stored);
  } catch {
    return { kind: "stay" };
  }
  if (here.search || here.hash) return { kind: "stay" };
  if (target.origin === here.origin) return { kind: "stay" };
  return { kind: "navigate", url: stored };
}

export async function hubAnswers(
  url: string,
  options: {
    timeoutMs?: number;
    fetchImpl?: (url: string, init: RequestInit) => Promise<unknown>;
  } = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 2500;
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetchImpl(url, {
      method: "HEAD",
      mode: "no-cors",
      cache: "no-store",
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
