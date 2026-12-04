import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { scheduleLeaveGuardReconcile, setLeaveGuard } from "../lib/leaveGuard";

export function useLeaveGuard(canLeave: () => boolean, dirty = false): void {
  const ref = useRef(canLeave);
  const location = useLocation();
  useEffect(() => {
    ref.current = canLeave;
  });
  useEffect(() => setLeaveGuard(() => ref.current(), dirty), [dirty]);
  useEffect(() => {
    scheduleLeaveGuardReconcile();
  }, [location.key, location.pathname, location.search]);
}
