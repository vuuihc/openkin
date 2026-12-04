// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale } from "../../i18n";
import { NO_ACCOUNT, useAppStore } from "../../store/appStore";
import { AccountSection } from "./AccountSection";
import { startOIDC, unlinkIdentity } from "../../api/account";

vi.mock("../../api/account", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/account")>();
  return {
    ...actual,
    startOIDC: vi.fn(),
    unlinkIdentity: vi.fn(async () => {
      useAppStore.getState().setAccount({
        ...useAppStore.getState().account,
        linked: useAppStore.getState().account.linked.filter((l) => l.id !== "id-linked"),
      });
    }),
  };
});

const password = { id: "password", label: "password", kind: "password" as const };
const oidc = {
  id: "oidc:https://kin.example.com/dex",
  label: "GitHub / Google",
  kind: "oidc" as const,
  start_url: "/api/auth/oidc/start",
};

function setAccount(identities: string[], linked: { id: string; provider: string }[] = []): void {
  useAppStore.setState({
    account: { ...NO_ACCOUNT, enabled: true, authenticated: true, providers: [password, oidc], identities, linked },
  });
}

function withNativeShell(fn: () => void) {
  const scope = globalThis as { Capacitor?: unknown };
  const previous = scope.Capacitor;
  scope.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => "ios",
    Plugins: {
      KinHubConfig: {
        getHubUrl: () => Promise.resolve({ url: "https://kin.example.com" }),
        setHubUrl: () => Promise.resolve({ url: "https://kin.example.com" }),
        clearHubUrl: () => Promise.resolve(),
        openSystemBrowser: () => Promise.resolve(),
        takeAuthCallback: () => Promise.resolve({ url: "" }),
      },
    },
  };
  try {
    fn();
  } finally {
    scope.Capacitor = previous;
  }
}

beforeEach(() => {
  setLocale("en");
  vi.clearAllMocks();
  useAppStore.setState({ toasts: [] });
  window.history.replaceState({}, "", "/");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AccountSection", () => {
  it("lists credentials, supports linking/unlinking via facade controls, and handles legacy providers", async () => {
    const user = userEvent.setup();
    setAccount([password.id]);
    const first = render(<AccountSection />);
    await user.click(screen.getByRole("button", { name: "Link GitHub / Google" }));
    expect(startOIDC).toHaveBeenCalledWith(oidc, "/settings");
    first.unmount();

    setAccount(
      [password.id, oidc.id],
      [{ id: "id-password", provider: password.id }, { id: "id-linked", provider: oidc.id }],
    );
    render(<AccountSection />);
    expect(screen.getByText("Password")).toBeTruthy();
    expect(screen.getByText("GitHub / Google")).toBeTruthy();
    const linkAnother = screen.getByRole("button", { name: "Link another sign-in" });
    expect(linkAnother.className).toContain("kin-btn-secondary");
    expect(screen.getByRole("button", { name: "Sign out" }).className).toContain("kin-btn-secondary");

    await user.click(linkAnother);
    expect(startOIDC).toHaveBeenLastCalledWith(oidc, "/settings");

    const remove = screen.getByRole("button", { name: "Remove GitHub / Google" });
    expect(remove.getAttribute("aria-label")).toBe("Remove GitHub / Google");
    expect(remove.className).toContain("min-h-0!");
    expect(remove.className).not.toMatch(/kin-btn-(primary|secondary|approve|deny)/);
    await user.click(remove);
    expect(unlinkIdentity).toHaveBeenCalledWith("id-linked");

    cleanup();
    setAccount(["password", "oidc:https://old.example.com"]);
    render(<AccountSection />);
    expect(screen.getByText("Another sign-in")).toBeTruthy();
  });

  it("hides link action in native shell while keeping credential labels and removal", () => {
    withNativeShell(() => {
      setAccount(
        [password.id, oidc.id],
        [{ id: "id-password", provider: password.id }, { id: "id-linked", provider: oidc.id }],
      );
      render(<AccountSection />);
      expect(screen.queryByRole("button", { name: "Link GitHub / Google" })).toBeNull();
      expect(
        screen.getByText(
          "Any of these signs you in. Linking another provider is done from the console in a desktop browser.",
        ),
      ).toBeTruthy();
      expect(screen.getByText("Password")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Remove GitHub / Google" })).toBeTruthy();
    });
  });

  it.each([
    ["/settings?auth_notice=linked&tab=account", "Sign-in method linked.", "?tab=account"],
    ["/settings?auth_error_code=identity_taken", "That login is already linked to another account.", ""],
  ])("handles OAuth link callback %s", (url, toast, remainingSearch) => {
    window.history.replaceState({}, "", url);
    setAccount([password.id, oidc.id]);
    render(<AccountSection />);
    expect(useAppStore.getState().toasts.map((entry) => entry.message)).toContain(toast);
    expect(window.location.pathname).toBe("/settings");
    expect(window.location.search).toBe(remainingSearch);
  });
});
