export type SheetExit = {
  close: () => void;
  finish: () => void;
  done: Promise<void>;
};

const handles: SheetExit[] = [];

export function registerSheetExit(close: () => void): SheetExit {
  let settled = false;
  let resolve!: () => void;
  const done = new Promise<void>((r) => {
    resolve = r;
  });
  const handle: SheetExit = {
    close,
    done,
    finish() {
      if (settled) return;
      settled = true;
      const at = handles.lastIndexOf(handle);
      if (at >= 0) handles.splice(at, 1);
      resolve();
    },
  };
  handles.push(handle);
  return handle;
}

export function closeTopSheet(timeoutMs = 1000): Promise<void> {
  const handle = handles[handles.length - 1];
  if (!handle) return Promise.resolve();
  const closed = handle.done;
  handle.close();
  return Promise.race([
    closed,
    new Promise<void>((resolve) => {
      window.setTimeout(resolve, timeoutMs);
    }),
  ]);
}

/** Test hook: drop handles a failed test left behind. */
export function resetSheetExits(): void {
  handles.length = 0;
}
