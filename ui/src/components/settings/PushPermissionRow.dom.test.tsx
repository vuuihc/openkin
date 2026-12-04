// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PushPermissionRow } from "./PushPermissionRow";
import { setLocale } from "../../i18n";
import type { NativePushApi, NativePushPlugin } from "../../lib/nativePush";

const pluginWith = (
  status: "granted" | "denied" | "prompt",
  overrides: Partial<NativePushPlugin> = {},
): NativePushPlugin => ({
  permission: vi.fn(async () => ({ status })),
  requestPermission: vi.fn(async () => ({ status: "granted" as const })),
  register: vi.fn(async () => ({
    installId: "install-1",
    token: "token-1",
    environment: "production" as const,
  })),
  unregister: vi.fn(async () => undefined),
  openSettings: vi.fn(async () => undefined),
  ...overrides,
});

const apiWith = (registerPushDevice = vi.fn(async () => ({ id: "device-1" }))): NativePushApi => ({
  registerPushDevice,
  deletePushDevice: vi.fn(async () => undefined),
});

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
});

describe("PushPermissionRow", () => {
  it("renders nothing outside iPhone shell or when granted, and repairs missing registration", async () => {
    const outside = render(<PushPermissionRow plugin={null} api={apiWith()} />);
    expect(outside.container.innerHTML).toBe("");
    outside.unmount();

    const plugin = pluginWith("granted");
    const api = apiWith();
    const granted = render(<PushPermissionRow plugin={plugin} api={api} />);
    await waitFor(() => expect(plugin.permission).toHaveBeenCalled());
    await waitFor(() =>
      expect(api.registerPushDevice).toHaveBeenCalledWith(
        expect.objectContaining({ install_id: "install-1", token: "token-1" }),
      ),
    );
    expect(granted.container.innerHTML).toBe("");
    granted.unmount();
    localStorage.clear();

    const failingApi = apiWith(vi.fn().mockRejectedValue(new Error("offline")));
    render(<PushPermissionRow plugin={pluginWith("granted")} api={failingApi} />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Enable notifications" })).toBeTruthy();
  });

  it("prompts via primary facade button, registers iOS device, and hides once granted", async () => {
    const plugin = pluginWith("prompt");
    const api = apiWith();
    render(<PushPermissionRow plugin={plugin} api={api} />);

    const enable = await screen.findByRole("button", { name: "Enable notifications" });
    expect(enable.className).toContain("kin-btn-primary");
    await userEvent.click(enable);

    await waitFor(() =>
      expect(api.registerPushDevice).toHaveBeenCalledWith(
        expect.objectContaining({ install_id: "install-1", token: "token-1", platform: "ios" }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: "Enable notifications" })).toBeNull());
  });

  it("opens system settings when denied and re-reads permission on window focus", async () => {
    const permission = vi
      .fn()
      .mockResolvedValueOnce({ status: "denied" })
      .mockResolvedValue({ status: "granted" });
    const plugin = pluginWith("denied", { permission });
    render(<PushPermissionRow plugin={plugin} api={apiWith()} />);

    const open = await screen.findByRole("button", { name: "Open system settings" });
    expect(screen.queryByRole("button", { name: "Enable notifications" })).toBeNull();
    await userEvent.click(open);
    expect(plugin.openSettings).toHaveBeenCalled();
    expect(plugin.requestPermission).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Open system settings" })).toBeNull());
  });

  it("recovers failed node registration on focus and surfaces slow register failure after focus", async () => {
    const p1 = vi.fn().mockResolvedValueOnce({ status: "prompt" }).mockResolvedValue({ status: "granted" });
    const registerPushDevice = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ id: "device-1" });
    const first = render(
      <PushPermissionRow plugin={pluginWith("prompt", { permission: p1 })} api={apiWith(registerPushDevice)} />,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Enable notifications" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Enable notifications" })).toBeNull());
    expect(registerPushDevice).toHaveBeenCalledTimes(2);
    first.unmount();

    let rejectRegister: (e: Error) => void = () => {};
    const p2 = vi.fn().mockResolvedValueOnce({ status: "prompt" }).mockResolvedValue({ status: "granted" });
    render(
      <PushPermissionRow
        plugin={pluginWith("prompt", {
          permission: p2,
          register: vi.fn(() => new Promise<never>((_, rej) => { rejectRegister = rej; })),
        })}
        api={apiWith()}
      />,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Enable notifications" }));
    window.dispatchEvent(new Event("focus"));
    expect(await screen.findByRole("button", { name: "Registering…" })).toBeTruthy();
    rejectRegister(new Error("offline"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  });
});
