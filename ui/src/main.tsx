import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { bootstrapTokenFromURL, getToken } from "./api/client";
import {
  applyVisitGate,
  AuthError,
  beginUnansweredAccountProbe,
  clearAuthErrorFromURL,
  cleanVisitCredentials,
  endUnansweredAccountProbe,
  refreshAccount,
  signInWithLink,
} from "./api/account";
import { AstryxProvider } from "./design/AstryxProvider";
import { useAppStore } from "./store/appStore";
import { loginVisit, withoutLoginHash } from "./lib/loginLink";
import { hubAnswers, hubBootPlan } from "./lib/hubBoot";
import { bootProbe } from "./lib/bootProbe";
import { linkExchange, linkVisitPlan } from "./lib/linkExchange";
import type { AuthErrorCode } from "./lib/accountGate";
import { checkConsoleVersion } from "./lib/consoleVersion";
import { ConsoleReady } from "./lib/consoleInteractive";
import { currentHubUrl, hubConfigPlugin } from "./lib/hubConfig";
import { initTheme } from "./lib/theme";
import { cleanupLegacyWebPush } from "./lib/legacyWebPush";
import { synthesizePhoneParent } from "./lib/phoneDeepLinkParent";
import "./index.css";

initTheme();
// Web Push is gone; retire the worker an older console may have installed.
void cleanupLegacyWebPush();

const root = document.getElementById("root");
if (!root) {
  throw new Error("root element missing");
}

function showLinkFailure(err: unknown): void {
  const authErr = err instanceof AuthError ? err : new AuthError("sign_in_failed", "");
  const url = new URL(window.location.href);
  url.searchParams.set("auth_error_code", authErr.code);
  if (authErr.message) url.searchParams.set("auth_error", authErr.message);
  window.history.replaceState({}, "", url.toString());
}

async function bootIntoStoredHub(): Promise<boolean> {
  const plugin = hubConfigPlugin();
  if (!plugin) return false;
  let stored = "";
  try {
    stored = await currentHubUrl(plugin);
  } catch {
    return false;
  }
  const plan = hubBootPlan({
    inShell: true,
    storedUrl: stored,
    here: window.location.href,
  });
  if (plan.kind === "stay") return false;
  if (!(await hubAnswers(plan.url))) return false;
  try {
    await plugin.setHubUrl({ url: plan.url, confirm: true });
    return true;
  } catch {
    return false;
  }
}

function watchConsoleVersion(): void {
  const check = (): void => {
    try {
      const script = document.querySelector<HTMLScriptElement>(
        'script[type="module"][src*="/assets/index-"]',
      );
      void checkConsoleVersion({
        fetchImpl: (url, init) => window.fetch(url, init),
        currentEntry: script?.getAttribute("src") ?? null,
        reload: () => window.location.reload(),
        storage: window.sessionStorage,
      });
    } catch {
      // A version check is a courtesy; it never breaks the console.
    }
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) check();
  });
}

void (async () => {
  if (await bootIntoStoredHub()) return;
  await bootstrapTokenFromURL();
  const plan = linkVisitPlan(loginVisit(window.location.hash));
  let linkFailed = false;

  /** Report a failed link, and remember it for the account probe's decision. */
  const failLink = (code: AuthErrorCode, message = ""): void => {
    linkFailed = true;
    showLinkFailure(new AuthError(code, message));
  };

  const boot = async (): Promise<void> => {
    if (!getToken()) beginUnansweredAccountProbe();
    await bootProbe({
      probe: refreshAccount(),
      linkFailed,
      hasDeviceToken: () => !!getToken(),
      setAuthOk: () => useAppStore.getState().setAuthOk(),
      applyVisitGate,
      endUnanswered: endUnansweredAccountProbe,
      cleanVisitCredentials,
      clearAuthErrorFromURL,
      render: () => {
        synthesizePhoneParent();
        createRoot(root).render(
          <StrictMode>
            <AstryxProvider>
              <BrowserRouter>
                {/* Reports the first committed screen to the desktop shell; the
                    splash is gone at this point. Renders nothing. */}
                <ConsoleReady />
                <App />
              </BrowserRouter>
            </AstryxProvider>
          </StrictMode>,
        );
        watchConsoleVersion();
      },
    });
  };

  if (plan.kind !== "none") {
    window.history.replaceState({}, "", withoutLoginHash(window.location.href));
  }
  if (plan.kind === "malformed") {
    failLink("login_link_invalid");
    await boot();
  } else if (plan.kind === "exchange") {
    await linkExchange({
      token: plan.token,
      exchange: signInWithLink,
      boot,
      onFailed: failLink,
      reprobe: refreshAccount,
      setAuthOk: () => useAppStore.getState().setAuthOk(),
      cleanVisitCredentials,
      clearAuthErrorFromURL,
    });
  } else {
    await boot();
  }
})();
