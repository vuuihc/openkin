import { FormEvent, useEffect, useState } from "react";
import { setToken } from "../api/client";
import {
  currentHubUrl,
  hubConfigPlugin,
  isHubShell,
  parseConnectLink,
  takeConnectLink,
} from "../lib/hubConfig";
import { useT } from "../i18n/react";
import { useAppStore } from "../store/appStore";
import Button from "./ui/Button";

export default function ConnectScreen({ reason }: { reason: "missing" | "unauthorized" }) {
  const setAuthOk = useAppStore((s) => s.setAuthOk);
  const tr = useT();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [shellUrl, setShellUrl] = useState<string | null>(null);
  const [insecure, setInsecure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const plugin = hubConfigPlugin();

  useEffect(() => {
    if (!plugin) return;
    let cancelled = false;
    void currentHubUrl(plugin).then((url) => {
      if (!cancelled) setShellUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [plugin]);

  useEffect(() => {
    if (!plugin || !isHubShell()) return;
    let cancelled = false;
    void takeConnectLink(plugin).then((raw) => {
      if (cancelled || !raw) return;
      const hub = parseConnectLink(raw);
      if (hub) {
        setValue(hub);
        setError(null);
        setInsecure(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [plugin]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const token = value.trim();
    if (!token) {
      setError(tr("connect.pasteToContinue"));
      return;
    }
    setToken(token);
    setAuthOk();
    // Hard reload so WS and all pages re-bind with the new token.
    window.location.reload();
  }

  async function submitHubUrl(e: FormEvent) {
    e.preventDefault();
    if (!plugin || busy) return;
    const raw = value.trim();
    if (!raw) {
      setError(tr("connect.hubInvalid"));
      return;
    }
    if (!/^https?:\/\//i.test(raw)) {
      setError(tr("connect.hubInvalid"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const confirmed = insecure !== null;
      const result = await plugin.setHubUrl({ url: raw, confirm: confirmed });
      if (result.insecure && !confirmed) {
        setInsecure(result.url);
        setBusy(false);
        return;
      }
      setInsecure(null);
      setShellUrl(result.url);
    } catch {
      setBusy(false);
      setError(tr("connect.hubInvalid"));
    }
  }

  const title =
    reason === "unauthorized" ? tr("connect.unauthorizedTitle") : tr("connect.missingTitle");

  const blurb =
    reason === "unauthorized" ? tr("connect.unauthorizedBlurb") : tr("connect.missingBlurb");

  const showHubForm = isHubShell();
  const fieldClass =
    "w-full min-h-11 rounded-xl border border-kin-hairline-strong bg-kin-bg px-3 py-2.5 text-strong leading-5 text-kin-text placeholder:text-kin-muted focus:outline-none focus:ring-1 focus:ring-kin-focus-ring";

  return (
    <div className="touch-lg min-h-[100dvh] flex flex-col items-center justify-center px-safe py-10 bg-[var(--kin-page)] text-kin-text">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-kin-hairline-strong bg-kin-elevated text-hero leading-8 font-bold text-kin-blue-ink">
            K
          </div>
          <h1 className="text-hero leading-7 font-semibold text-kin-text">
            {showHubForm && !shellUrl ? tr("connect.hubTitle") : title}
          </h1>
          <p className="text-strong text-kin-muted leading-prose">
            {showHubForm && !shellUrl ? tr("connect.hubBlurb") : blurb}
          </p>
        </div>

        <form
          onSubmit={showHubForm ? submitHubUrl : onSubmit}
          className="rounded-2xl bg-kin-elevated p-5 space-y-4 shadow-e3"
        >
          <label className="block space-y-1.5">
            <span className="text-body leading-4 font-medium text-kin-muted">
              {tr(showHubForm ? "connect.hubLabel" : "connect.tokenLabel")}
            </span>
            <input
              type={showHubForm ? "url" : "text"}
              inputMode={showHubForm ? "url" : undefined}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
                if (showHubForm) setInsecure(null);
              }}
              placeholder={tr(showHubForm ? "connect.hubPlaceholder" : "connect.pasteToken")}
              className={showHubForm ? fieldClass : `${fieldClass} font-mono`}
            />
          </label>

          {showHubForm && insecure && (
            <div
              className="rounded-xl border border-kin-hairline-strong bg-kin-bg px-4 py-3 space-y-2"
              role="alert"
            >
              <p className="text-strong font-medium text-kin-orange-ink">
                {tr("connect.hubInsecureTitle")}
              </p>
              <p className="text-body leading-prose text-kin-muted">
                {tr("connect.hubInsecureBody")}
              </p>
              <Button type="submit" variant="secondary" className="w-full">
                {tr("connect.hubInsecureConfirm")}
              </Button>
            </div>
          )}

          {error && (
            <p className="text-strong leading-5 text-kin-red-ink" role="alert">
              {error}
            </p>
          )}

          <Button type="submit" variant="default" disabled={showHubForm && busy} className="w-full">
            {showHubForm
              ? busy
                ? tr("connect.hubChanged")
                : tr("connect.hubConnect")
              : tr("connect.connect")}
          </Button>
        </form>

        {showHubForm ? (
          <div className="rounded-xl border border-kin-hairline-strong bg-kin-elevated/40 px-4 py-3 text-body text-kin-muted space-y-2 leading-prose">
            <p>{tr("connect.hubBlurb")}</p>
          </div>
        ) : (
          <div className="rounded-xl border border-kin-hairline-strong bg-kin-elevated/40 px-4 py-3 text-body text-kin-muted space-y-2 leading-prose">
            <p className="font-medium text-kin-muted">{tr("connect.whereTitle")}</p>
            <ul className="list-disc pl-4 space-y-1">
              <li>
                {tr("connect.whereHost")} <code className="text-kin-secondary">~/.kin/token</code>
              </li>
              <li>
                {tr("connect.whereDevice")}{" "}
                <span className="text-kin-secondary">{tr("connect.whereSettings")}</span>{" "}
                {tr("connect.whereSettingsHint")}
              </li>
              <li>
                {tr("connect.whereTerminal")} {tr("connect.whereServe")}{" "}
                <code className="text-kin-secondary">kin serve</code> includes{" "}
                <code className="text-kin-secondary">?token=</code>
              </li>
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
