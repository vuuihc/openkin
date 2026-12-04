import { useMinWidth } from "../hooks/useMinWidth";
import NewChatPage from "./NewChatPage";
import SessionsPage from "./SessionsPage";

export default function SessionsRoute() {
  const wide = useMinWidth(768);
  return wide ? <NewChatPage /> : <SessionsPage />;
}
