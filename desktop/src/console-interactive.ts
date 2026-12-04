export type ConsoleInteractiveDeps = { trace: (name: string) => void; isConsoleURL: (url: string) => boolean };

export function createConsoleInteractiveRecorder(deps: ConsoleInteractiveDeps): (senderUrl: string) => boolean {
  let marked = false;
  return (senderUrl: string): boolean => {
    if (marked || !deps.isConsoleURL(senderUrl)) return false;
    marked = true;
    deps.trace("console-interactive");
    return true;
  };
}
