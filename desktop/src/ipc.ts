import { BrowserWindow, dialog, ipcMain } from "electron";
import { listExternalApps, openPathInApp, type ExternalAppId } from "./open-external";
import { createConsoleInteractiveRecorder } from "./console-interactive";
import { isConsoleURL } from "./console-url";
import { traceStartup } from "./startup-trace";

type SelectDirectoryOpts = { defaultPath?: string; title?: string };
let registered = false;

export function registerIpcHandlers(): void {
  if (registered) return;
  registered = true;

  const recordConsoleInteractive = createConsoleInteractiveRecorder({ trace: traceStartup, isConsoleURL });
  ipcMain.on("kin:console-interactive", (event) => {
    try {
      recordConsoleInteractive(event.senderFrame?.url ?? event.sender.getURL());
    } catch {}
  });

  ipcMain.handle("kin:select-directory", async (event, opts: SelectDirectoryOpts = {}): Promise<string | null> => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const properties: Array<"openDirectory" | "createDirectory" | "dontAddToRecent"> = ["openDirectory", "createDirectory"];
    if (process.platform === "win32") properties.push("dontAddToRecent");
    const dialogOpts: Electron.OpenDialogOptions = {
      title: opts.title || "Select working directory",
      defaultPath: opts.defaultPath || undefined,
      properties,
      message: process.platform === "darwin" ? "Choose a project folder for this task" : undefined,
    };
    const result = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts);
    return result.canceled || !result.filePaths?.length ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle("kin:list-external-apps", async () => listExternalApps());

  ipcMain.handle(
    "kin:open-in-app",
    async (_event, payload: { path?: string; appId?: ExternalAppId }): Promise<{ ok: true } | { ok: false; error: string }> => {
      try {
        if (!payload?.path || !payload?.appId) return { ok: false, error: "path and appId are required" };
        await openPathInApp(payload.path, payload.appId);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  console.log("[kin-desktop] IPC handlers registered");
}
