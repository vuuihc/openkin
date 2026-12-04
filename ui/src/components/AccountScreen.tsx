import { FormEvent, useEffect, useRef, useState } from "react";
import {
  AuthError,
  claimOwner,
  exchangeLoginCode,
  joinHub,
  signIn,
  signInWithLink,
  startOIDC,
} from "../api/account";
import { authErrorText, CODE_FIELDS, prefilledCode } from "../lib/accountGate";
import {
  hubConfigPlugin,
  newDeviceKey,
  parseAuthCallback,
  takeAuthCallback,
  type HubConfigPlugin,
} from "../lib/hubConfig";
import { withoutClaimHash } from "../lib/loginLink";
import { hasFinePointer } from "../lib/pointer";
import { returnToFrom } from "../lib/returnTo";
import { useT } from "../i18n/react";
import { useAppStore, type AccountMode, type AccountProvider } from "../store/appStore";
import Button from "./ui/Button";

const FIELD_INPUT_CLASS =
  "w-full min-h-11 rounded-xl border border-kin-hairline-strong bg-kin-bg px-3 py-2.5 text-strong leading-5 text-kin-text placeholder:text-kin-muted focus:outline-none focus:ring-1 focus:ring-kin-focus-ring";

function dispatchSignInFailed(code: string, message = ""): void {
  window.dispatchEvent(
    new CustomEvent("kin:app-sign-in-failed", { detail: { code, message } }),
  );
}

const COPY: Record<AccountMode, { title: string; blurb: string; action: string }> = {
  claim: {
    title: "account.claimTitle",
    blurb: "account.claimBlurb",
    action: "account.claimAction",
  },
  join: { title: "account.joinTitle", blurb: "account.joinBlurb", action: "account.joinAction" },
  login: {
    title: "account.loginTitle",
    blurb: "account.loginBlurb",
    action: "account.loginAction",
  },
};

/** The OIDC callback reports failures through the URL, not a JSON body. */
function takeAuthErrorFromURL(): { code: string; message: string } | null {
  const params = new URLSearchParams(window.location.search);
  const message = params.get("auth_error");
  const code = params.get("auth_error_code");
  if (!message && !code) return null;
  for (const key of ["auth_error", "auth_error_code", "auth_notice"]) {
    params.delete(key);
  }
  const qs = params.toString();
  window.history.replaceState(
    {},
    "",
    window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash,
  );
  return { code: code || "sign_in_failed", message: message || "" };
}

function reloadClean(): void {
  const url = new URL(window.location.href);
  for (const key of ["auth_error", "auth_error_code", "auth_notice", "invite", "claim"]) {
    url.searchParams.delete(key);
  }
  window.location.replace(withoutClaimHash(url.toString()));
}

export default function AccountScreen({ mode }: { mode: AccountMode }) {
  const account = useAppStore((s) => s.account);
  const requireAccount = useAppStore((s) => s.requireAccount);
  const tr = useT();

  const enrolling = mode !== "login";
  const copy = COPY[mode];
  const codeField = mode === "login" ? null : CODE_FIELDS[mode];
  const focusOnMount = hasFinePointer();

  const [code, setCode] = useState(() =>
    prefilledCode(mode, window.location.search, window.location.hash),
  );
  const [codeCameFromLink] = useState(
    () => prefilledCode(mode, window.location.search, window.location.hash) !== "",
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);

  const readVisitURL = useRef(false);
  useEffect(() => {
    if (readVisitURL.current) return;
    readVisitURL.current = true;
    setError(takeAuthErrorFromURL());
    const hasQueryClaim = new URLSearchParams(window.location.search).has("claim");
    const hasHashClaim = new URLSearchParams(window.location.hash.replace(/^#/, "")).has("claim");
    if (hasQueryClaim || hasHashClaim) {
      const url = new URL(window.location.href);
      url.searchParams.delete("claim");
      const cleaned = withoutClaimHash(url.toString());
      if (cleaned !== window.location.href) {
        window.history.replaceState({}, "", cleaned);
      }
    }
  }, []);

  function switchToSignIn(): void {
    const url = new URL(window.location.href);
    url.searchParams.delete("invite");
    window.history.replaceState({}, "", url.toString());
    requireAccount("login");
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "claim") {
        await claimOwner({ code, email, password, displayName });
      } else if (mode === "join") {
        await joinHub({ code, email, password, displayName });
      } else {
        await signIn(email, password);
      }
      reloadClean();
    } catch (err) {
      setError(
        err instanceof AuthError
          ? { code: err.code, message: err.message }
          : { code: "sign_in_failed", message: "" },
      );
      setBusy(false);
    }
  }

  const oidcProviders = account.providers.filter((p) => p.kind === "oidc");
  const errorText = error ? authErrorText(error, tr) : null;

  const plugin = hubConfigPlugin();
  useAppSignInCallback(plugin, setError);

  return (
    <div className="touch-lg min-h-[100dvh] flex flex-col items-center justify-center px-safe py-10 bg-[var(--kin-page)] text-kin-text">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-kin-hairline-strong bg-kin-elevated text-hero leading-8 font-bold text-kin-blue-ink">
            K
          </div>
          <h1 className="text-hero leading-7 font-semibold text-kin-text">{tr(copy.title)}</h1>
          <p className="text-strong text-kin-muted leading-prose">{tr(copy.blurb)}</p>
        </div>

        <form onSubmit={onSubmit} className="rounded-2xl bg-kin-elevated p-5 space-y-4 shadow-e3">
          {codeField && (
            <label className="block space-y-1.5">
              <span className="text-body leading-4 font-medium text-kin-muted">
                {tr(codeField.label)}
              </span>
              <input
                type="text"
                required
                autoFocus={focusOnMount}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                value={code}
                onChange={(e) => setCode(codeField.format(e.target.value))}
                placeholder={tr(codeField.placeholder)}
                className="w-full min-h-11 rounded-xl border border-kin-hairline-strong bg-kin-bg px-3 py-2.5 font-mono text-subtitle leading-6 tracking-label text-kin-text placeholder:tracking-normal placeholder:text-kin-muted focus:outline-none focus:ring-1 focus:ring-kin-focus-ring"
              />
            </label>
          )}

          <label className="block space-y-1.5">
            <span className="text-body leading-4 font-medium text-kin-muted">
              {tr("account.emailLabel")}
            </span>
            <input
              type="email"
              required
              autoFocus={mode === "login" && focusOnMount}
              autoComplete="email"
              inputMode="email"
              autoCapitalize="off"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={tr("account.emailPlaceholder")}
              className={FIELD_INPUT_CLASS}
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-body leading-4 font-medium text-kin-muted">
              {tr("account.passwordLabel")}
            </span>
            <input
              type="password"
              required
              autoComplete={enrolling ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={enrolling ? tr("account.newPasswordPlaceholder") : "••••••••"}
              className={FIELD_INPUT_CLASS}
            />
            {enrolling && (
              <span className="block text-body leading-4 text-kin-muted">
                {tr("account.passwordHint")}
              </span>
            )}
          </label>

          {enrolling && (
            <label className="block space-y-1.5">
              <span className="text-body leading-4 font-medium text-kin-muted">
                {tr("account.nameLabel")}
              </span>
              <input
                type="text"
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={tr("account.namePlaceholder")}
                className={FIELD_INPUT_CLASS}
              />
            </label>
          )}

          {errorText && (
            <p className="text-strong leading-5 text-kin-red-ink" role="alert">
              {errorText}
            </p>
          )}

          <Button type="submit" variant="default" disabled={busy} className="w-full">
            {busy ? tr("account.working") : tr(copy.action)}
          </Button>

          {/* Federated sign-in is offered only when signing in. Claiming and
              joining both spend a code that the provider flow does not carry,
              so the callback can only answer "this hub already has an owner" —
              a false statement on an unclaimed Hub and a dead end either way.
              The account is created with a password, then linked from Settings. */}
          {mode === "login" && oidcProviders.length > 0 && (
            <div className="space-y-3 pt-1">
              <div className="flex items-center gap-3">
                <span className="h-px flex-1 bg-kin-hairline-strong" />
                <span className="text-body leading-4 text-kin-muted">
                  {tr("account.orDivider")}
                </span>
                <span className="h-px flex-1 bg-kin-hairline-strong" />
              </div>
              {oidcProviders.map((provider) => (
                <OIDCButton key={provider.id} provider={provider} label={tr} plugin={plugin} />
              ))}
            </div>
          )}
        </form>

        {/* The way out of an invitation.
            A join link is the one way in that reaches people it was not meant
            for: it gets forwarded, it gets bookmarked, and whoever already has
            an account here cannot spend it. Without this they are pinned to a
            form that can only fail, with the address bar as the only exit --
            which is not an exit on a phone. */}
        {mode === "join" && (
          <p className="text-center text-body leading-5 text-kin-muted">
            {tr("account.haveAccount")}{" "}
            <Button
              type="button"
              variant="quiet"
              onClick={switchToSignIn}
              className="rounded underline-offset-2 hover:bg-transparent hover:underline"
            >
              {tr("account.signInInstead")}
            </Button>
          </p>
        )}

        {/* What the login form is asking for, and what to do when the answer is
            gone. Both sentences exist because the account is chosen at claim
            time and then never shown again: the console stores only an argon2
            hash, so "I forgot" has no self-service path by design. The way back
            in is a one-time link the operator's agent mints on the Hub, which is
            why this text names an agent rather than a shell command: the person
            reading a login screen is not the person who can run one. */}
        {mode === "login" && (
          <div className="rounded-xl border border-kin-hairline-strong bg-kin-elevated/40 px-4 py-3 text-body text-kin-muted space-y-2 leading-prose">
            <p>
              <span className="font-medium text-kin-muted">{tr("account.loginWhereTitle")}</span>{" "}
              {tr("account.loginWhereBody")}
            </p>
            <p>
              <span className="font-medium text-kin-muted">{tr("account.forgotTitle")}</span>{" "}
              {tr("account.forgotBody")}
            </p>
          </div>
        )}

        {/* A claim link arrives with the code already in the field, so the
            "where do I find it" paragraph is left out in that case -- telling
            somebody to look for what is on their screen is how a working link
            reads as broken. */}
        {mode === "claim" && (
          <div className="rounded-xl border border-kin-hairline-strong bg-kin-elevated/40 px-4 py-3 text-body text-kin-muted space-y-2 leading-prose">
            {codeCameFromLink ? (
              <p>{tr("account.claimLinkBody")}</p>
            ) : (
              <>
                <p className="font-medium text-kin-muted">{tr("account.whereTitle")}</p>
                <p>{tr("account.whereBody")}</p>
              </>
            )}
            {!account.claimable && (
              <p className="text-kin-orange-ink/90">{tr("account.codeExpired")}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function OIDCButton({
  provider,
  label,
  plugin,
}: {
  provider: AccountProvider;
  label: ReturnType<typeof useT>;
  plugin: HubConfigPlugin | null;
}) {
  const setPending = useAppStore((s) => s.setPendingAppSignIn);
  return (
    <Button
      type="button"
      variant="secondary"
      className="w-full"
      onClick={() => {
        if (!plugin) {
          startOIDC(provider, returnToFrom(window.location));
          return;
        }
        setPending({
          deviceKey: newDeviceKey(),
          open: (url) => {
            plugin.openSystemBrowser({ url }).catch(() => {
              setPending(null);
              dispatchSignInFailed("browser_unavailable");
            });
          },
        });
        startOIDC(provider, returnToFrom(window.location));
      }}
    >
      {label("account.continueWith", { provider: provider.label })}
    </Button>
  );
}

function useAppSignInCallback(
  plugin: HubConfigPlugin | null,
  setError: (error: { code: string; message: string } | null) => void,
): void {
  const pending = useAppStore((s) => s.pendingAppSignIn);
  const setPending = useAppStore((s) => s.setPendingAppSignIn);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!plugin || !pending || busy) return;
    let cancelled = false;
    const poll = async () => {
      const raw = await takeAuthCallback(plugin);
      if (cancelled) return;
      if (!raw) return;
      const callback = parseAuthCallback(raw);
      if (!callback) return; // mangled URL: not ours to answer, keep polling
      if (callback.kind === "error" && callback.deviceKey !== pending.deviceKey) {
        return;
      }
      setBusy(true);
      setPending(null);
      if (callback.kind === "error") {
        setBusy(false);
        dispatchSignInFailed(callback.code);
        return;
      }
      try {
        const token = await exchangeLoginCode(callback.code, pending.deviceKey);
        await signInWithLink(token);
        window.location.reload();
      } catch (err) {
        setBusy(false);
        if (err instanceof AuthError) dispatchSignInFailed(err.code, err.message);
        else dispatchSignInFailed("sign_in_failed");
      }
    };
    const timer = window.setInterval(() => void poll(), 400);
    void poll();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [plugin, pending, busy, setPending]);

  useEffect(() => {
    if (!plugin) return;
    const onFailed = (event: Event) => {
      const detail = (event as CustomEvent<{ code?: string; message?: string } | null>).detail;
      setError({
        code: detail?.code || "sign_in_failed",
        message: detail?.message || "",
      });
    };
    window.addEventListener("kin:app-sign-in-failed", onFailed);
    return () => window.removeEventListener("kin:app-sign-in-failed", onFailed);
  }, [plugin, setError]);
}
