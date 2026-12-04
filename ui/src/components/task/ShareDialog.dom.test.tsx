// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionShare, getSessionShare, revokeSessionShare } from "../../api/client";
import { t } from "../../i18n";
import ShareDialog from "./ShareDialog";

vi.mock("../../api/client", () => ({
  ApiError: class ApiError extends Error {},
  getSessionShare: vi.fn(),
  createSessionShare: vi.fn(),
  revokeSessionShare: vi.fn(),
}));

const mocked = {
  getSessionShare: vi.mocked(getSessionShare),
  createSessionShare: vi.mocked(createSessionShare),
  revokeSessionShare: vi.mocked(revokeSessionShare),
};

afterEach(() => vi.clearAllMocks());

describe("ShareDialog", () => {
  it("mints and autofocuses a read-only link on origin, revokes live links, closes on Esc, and resets on task/reopen", async () => {
    mocked.getSessionShare.mockResolvedValue({ active: false });
    mocked.createSessionShare.mockResolvedValue({ token: "tok-123", created_at: 1, expires_at: 0 });
    const onClose = vi.fn();
    const { rerender, unmount } = render(<ShareDialog open onClose={onClose} taskId="task-1" />);
    await waitFor(() => expect(screen.getByText(t("task.shareInactive"))).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: t("task.shareCreate") }));
    const field = (await screen.findByLabelText(t("task.shareLinkLabel"))) as HTMLInputElement;
    expect(field.value).toBe(`${window.location.origin}/s/tok-123`);
    expect(field.readOnly).toBe(true);
    expect(field.classList.contains("kin-input")).toBe(true);
    expect(screen.getByText(t("task.shareOnlyOnce"))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field));

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    mocked.getSessionShare.mockResolvedValue({ active: false });
    rerender(<ShareDialog open onClose={onClose} taskId="task-2" />);
    await waitFor(() => expect(mocked.getSessionShare).toHaveBeenCalledWith("task-2"));
    expect(screen.queryByLabelText(t("task.shareLinkLabel"))).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: t("task.shareCreate") }));
    await screen.findByLabelText(t("task.shareLinkLabel"));
    rerender(<ShareDialog open={false} onClose={onClose} taskId="task-2" />);
    mocked.getSessionShare.mockResolvedValue({ active: false });
    rerender(<ShareDialog open onClose={onClose} taskId="task-2" />);
    await waitFor(() => expect(screen.getByText(t("task.shareInactive"))).toBeTruthy());
    expect(screen.queryByLabelText(t("task.shareLinkLabel"))).toBeNull();
    unmount();

    mocked.getSessionShare.mockResolvedValue({ active: true, created_at: 5 });
    mocked.revokeSessionShare.mockResolvedValue({ revoked: 1 });
    render(<ShareDialog open onClose={onClose} taskId="task-3" />);
    await waitFor(() => expect(screen.getByText(t("task.shareActive"))).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: t("task.shareRevoke") }));
    await waitFor(() => expect(mocked.revokeSessionShare).toHaveBeenCalledWith("task-3"));
    await waitFor(() => expect(screen.getByRole("button", { name: t("task.shareCreate") })).toBeTruthy());
    expect(screen.queryByLabelText(t("task.shareLinkLabel"))).toBeNull();
  });
});
