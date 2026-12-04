import { createContext, useContext } from "react";
import type { ReactNode } from "react";

const SplitSelectionContext = createContext<string | null>(null);

export function SplitSelectionProvider({
  value,
  children,
}: {
  /** The open task id, or null when the right pane is empty. */
  value: string | null;
  children: ReactNode;
}) {
  return (
    <SplitSelectionContext.Provider value={value}>
      {children}
    </SplitSelectionContext.Provider>
  );
}

/** The open conversation's task id in split mode, else null. */
export function useSplitSelection(): string | null {
  return useContext(SplitSelectionContext);
}
