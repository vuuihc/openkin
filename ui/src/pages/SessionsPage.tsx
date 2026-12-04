import SessionList from "../components/sessions/SessionList";

export default function SessionsPage() {
  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <SessionList shell="page" />
    </div>
  );
}
