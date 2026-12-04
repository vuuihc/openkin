import type { NavigateFunction } from "react-router-dom";

export function goBackToList(navigate: NavigateFunction): void {
  if ((window.history.state?.idx ?? 0) > 0) navigate(-1);
  else navigate("/sessions", { replace: true });
}
