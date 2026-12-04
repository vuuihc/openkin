import { createContext, useContext } from "react";
import type { ReactNode } from "react";

/**
 * KIN-MOBILE-001 R3 — the conversation the split's right pane is showing.
 *
 * The split already owns this id (`SplitListLayout` keys the conversation
 * pane by it), but the list column is handed in as an opaque node, so the
 * row cannot learn which conversation is open. This context is that one
 * value: `SplitListLayout` publishes it around the list column, and
 * `ConversationList` reads it to mark the row.
 *
 * Default `null`: a list rendered anywhere else — the phone stack, a test, a
 * future surface — has no selected row and paints exactly as before. Below
 * 768 the layout publishes `null` too, so the phone stack is never marked.
 */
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
