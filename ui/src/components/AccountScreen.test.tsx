// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { claimOwner, startOIDC } from "../api/account";
import { DEFAULT_LOCALE, setLocale } from "../i18n";
import { NO_ACCOUNT, useAppStore, type AccountProvider } from "../store/appStore";
import AccountScreen from "./AccountScreen";

vi.mock("../api/account", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/account")>();
  return { ...actual, claimOwner: vi.fn(), joinHub: vi.fn(), signIn: vi.fn(), startOIDC: vi.fn() };
});

const password: AccountProvider = { id: "password", label: "password", kind: "password" };
const oidc: AccountProvider = { id: "oidc:https://kin.example.com/dex", label: "GitHub / Google", kind: "oidc", start_url: "/api/auth/oidc/start" };

beforeEach(() => {
  setLocale("en");
  window.history.replaceState({}, "", "/");
  vi.clearAllMocks();
});
afterEach(() => {
  useAppStore.setState({ pendingAppSignIn: null });
  window.history.replaceState({}, "", "/");
  setLocale(DEFAULT_LOCALE);
});

describe("AccountScreen", () => {
  it("shows federated provider on login only, styles actions via shared Button, and preserves deep-link on web/iOS", () => {
    const deepLink = "/tasks/t1?panel=files&file=a%20b.html#frag";
    useAppStore.setState({ account: { ...NO_ACCOUNT, enabled: true, authenticated: false, providers: [password, oidc] } });
    window.history.replaceState({}, "", deepLink);

    render(<AccountScreen mode="login" />);
    const submit = screen.getByRole("button", { name: "Sign in" });
    const federated = screen.getByRole("button", { name: "Continue with GitHub / Google" });
    expect(submit.className.split(/\s+/)).toEqual(expect.arrayContaining(["kin-btn", "kin-btn-primary"]));
    expect(federated.className.split(/\s+/)).toEqual(expect.arrayContaining(["kin-btn", "kin-btn-secondary"]));
    expect(federated.className.split(/\s+/)).not.toContain("kin-btn-primary");
    fireEvent.click(federated);
    expect(vi.mocked(startOIDC).mock.calls[0]?.[1]).toBe(deepLink);

    const scope = globalThis as { Capacitor?: unknown };
    const prev = scope.Capacitor;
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
      fireEvent.click(federated);
      expect(vi.mocked(startOIDC)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(startOIDC).mock.calls[1]?.[1]).toBe(deepLink);
    } finally {
      scope.Capacitor = prev;
    }

    for (const mode of ["claim", "join"] as const) {
      cleanup();
      useAppStore.setState({ account: { ...NO_ACCOUNT, enabled: true, needsBootstrap: mode === "claim", claimable: mode === "claim", providers: [password, oidc] } });
      render(<AccountScreen mode={mode} />);
      expect(screen.queryByRole("button", { name: /^Continue with / })).toBeNull();
      if (mode === "join") {
        const jSubmit = screen.getByRole("button", { name: "Sign in" });
        expect(jSubmit.className.split(/\s+/)).toContain("kin-btn");
        expect(jSubmit.className.split(/\s+/)).not.toContain("kin-btn-primary");
      }
    }
  });

  it("extracts claim codes from query/hash, strips from URL, distinguishes typed code help, and submits claimOwner", async () => {
    useAppStore.setState({ account: { ...NO_ACCOUNT, enabled: true, needsBootstrap: true, claimable: true, providers: [password] } });

    for (const url of ["/?claim=abcde23456", "/#claim=abcde23456"]) {
      window.history.replaceState({}, "", url);
      const { unmount } = render(<AccountScreen mode="claim" />);
      expect((screen.getByLabelText("Claim code") as HTMLInputElement).value).toBe("ABCDE-23456");
      expect(screen.queryByText(/Where does the code come from/)).toBeNull();
      expect(screen.getByText(/Your claim code came from the link/)).toBeTruthy();
      expect(window.location.search).toBe("");
      expect(window.location.hash).toBe("");
      unmount();
    }

    window.history.replaceState({}, "", "/");
    render(<AccountScreen mode="claim" />);
    expect((screen.getByLabelText("Claim code") as HTMLInputElement).value).toBe("");
    expect(screen.getByText(/Where does the code come from/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Claim code"), { target: { value: "abcde23456" } });
    expect(screen.getByText(/Where does the code come from/)).toBeTruthy();
    expect(screen.queryByText(/Your claim code came from the link/)).toBeNull();

    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "owner@example.com" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "secret123" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Owner" } });
    fireEvent.click(screen.getByRole("button", { name: "Claim and sign in" }));
    await waitFor(() =>
      expect(claimOwner).toHaveBeenCalledWith({ code: "ABCDE-23456", email: "owner@example.com", password: "secret123", displayName: "Owner" }),
    );
  });

  it("preserves URL auth errors across StrictMode mount", () => {
    useAppStore.setState({ account: { ...NO_ACCOUNT, enabled: true, providers: [password] } });
    window.history.replaceState({}, "", "/?auth_error_code=login_link_invalid&auth_error=gone");
    render(<StrictMode><AccountScreen mode="login" /></StrictMode>);
    expect(screen.getByRole("alert").textContent).toContain("This sign-in link is not valid or has expired");
  });
});
