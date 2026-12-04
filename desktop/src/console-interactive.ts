export type ConsoleInteractiveDeps = {
  trace: (name: string) => void;
  isConsoleURL: (url: string) => boolean;
};

/** Returns whether this call was the one that stamped the mark. */
export function createConsoleInteractiveRecorder(
  deps: ConsoleInteractiveDeps,
): (senderUrl: string) => boolean {
  let marked = false;
  return (senderUrl: string): boolean => {
    if (marked) return false;
    if (!deps.isConsoleURL(senderUrl)) return false;
    marked = true;
    deps.trace("console-interactive");
    return true;
  };
}
