// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DEFAULT_LOCALE, setLocale } from "../i18n";
import type { HubConfigPlugin } from "../lib/hubConfig";
import ConnectScreen from "./ConnectScreen";

const installShell = (overrides: Partial<HubConfigPlugin> = {}) => {
  (globalThis as { Capacitor?: unknown }).Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => "ios",
    Plugins: {
      KinHubConfig: {
        getHubUrl: () => Promise.resolve({ url: "" }),
        setHubUrl: () => Promise.resolve({ url: "" }),
        clearHubUrl: () => Promise.resolve(),
        openSystemBrowser: () => Promise.resolve(),
        takeAuthCallback: () => Promise.resolve({ url: "" }),
        ...overrides,
      },
    },
  };
};

beforeEach(() => setLocale("en"));
afterEach(() => {
  delete (globalThis as { Capacitor?: unknown }).Capacitor;
  vi.restoreAllMocks();
  setLocale(DEFAULT_LOCALE);
});

describe("ConnectScreen", () => {
  it("pre-fills Hub URL from shell deep link and handles missing/empty connect slots", async () => {
    const takeConnectLink = vi.fn(() => Promise.resolve({ url: "kin://connect?url=https%3A%2F%2Fkin.example.com" }));
    installShell({ takeConnectLink });
    render(<ConnectScreen reason="missing" />);
    expect(((await screen.findByPlaceholderText("https://kin.example.com")) as HTMLInputElement).value).toBe("https://kin.example.com");
    expect(takeConnectLink).toHaveBeenCalled();

    cleanup();
    installShell({ takeConnectLink: () => Promise.resolve({ url: "" }) });
    render(<ConnectScreen reason="missing" />);
    expect(((await screen.findByPlaceholderText("https://kin.example.com")) as HTMLInputElement).value).toBe("");

    cleanup();
    installShell();
    render(<ConnectScreen reason="missing" />);
    expect(((await screen.findByPlaceholderText("https://kin.example.com")) as HTMLInputElement).value).toBe("");
  });

  it("puts actions on shared Buttons and requires explicit second-tap confirmation for plain HTTP", async () => {
    render(<ConnectScreen reason="missing" />);
    expect(screen.getByRole("button", { name: "Connect" }).className.split(/\s+/)).toEqual(expect.arrayContaining(["kin-btn", "kin-btn-primary"]));
    cleanup();

    const setHubUrl = vi.fn(({ url, confirm }: { url: string; confirm?: boolean }) =>
      Promise.resolve(confirm ? { url } : { url, insecure: true }),
    );
    installShell({ setHubUrl });
    render(<ConnectScreen reason="missing" />);
    const field = await screen.findByPlaceholderText("https://kin.example.com");
    const submit = screen.getByRole("button", { name: "Use this Hub" });
    expect(submit.className.split(/\s+/)).toContain("kin-btn-primary");

    fireEvent.change(field, { target: { value: "http://kin.example.com" } });
    fireEvent.click(submit);
    await waitFor(() => expect(setHubUrl).toHaveBeenNthCalledWith(1, { url: "http://kin.example.com", confirm: false }));
    expect(screen.getByRole("alert").textContent).toContain("This address is not HTTPS");

    const confirmBtn = screen.getByRole("button", { name: "Continue anyway" });
    expect(confirmBtn.className.split(/\s+/)).toContain("kin-btn-secondary");
    expect(confirmBtn.className.split(/\s+/)).not.toContain("kin-btn-primary");
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(setHubUrl).toHaveBeenNthCalledWith(2, { url: "http://kin.example.com", confirm: true }));
  });
});
