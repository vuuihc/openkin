import { Navigate } from "react-router-dom";
import { useMinWidth } from "../hooks/useMinWidth";
import { lastConversation } from "../lib/lastConversation";

export default function StartRoute() {
  const wide = useMinWidth(768);
  if (!wide) return <Navigate to="/sessions" replace />;
  const last = lastConversation();
  return <Navigate to={last ? `/tasks/${encodeURIComponent(last)}` : "/new"} replace />;
}
