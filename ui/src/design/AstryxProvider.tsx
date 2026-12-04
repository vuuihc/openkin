import { useSyncExternalStore, type ReactNode } from "react";
import { InternationalizationProvider, Theme } from "@astryxdesign/core";
import zhCN from "@astryxdesign/core/locales/zh-CN.generated.js";
import { useLocale } from "../i18n/react";
import { astryxLocaleFor, kinAstryxTheme } from "./astryxTheme";

type Scheme = "light" | "dark";

function readScheme(): Scheme {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function subscribeScheme(onChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

export function AstryxProvider({ children }: { children: ReactNode }): ReactNode {
  const scheme = useSyncExternalStore(subscribeScheme, readScheme, () => "dark" as const);
  const { locale } = useLocale();
  const astryxLocale = astryxLocaleFor(locale);
  return (
    <Theme theme={kinAstryxTheme} mode={scheme}>
      <InternationalizationProvider
        locale={astryxLocale}
        messages={astryxLocale === "zh-CN" ? { "zh-CN": zhCN } : undefined}
      >
        {children}
      </InternationalizationProvider>
    </Theme>
  );
}
