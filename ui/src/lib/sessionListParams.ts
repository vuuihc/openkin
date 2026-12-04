export const LIST_LIMIT = 100;
export const SEARCH_LIMIT = 200;

export type SessionListParams = {
  limit: number;
  q?: string;
  status?: string;
  /** The archived view: the other side of the archive, not a narrowing. */
  archived?: boolean;
  /** One routine's runs: the daemon's `routine_id` filter, like `status`. */
  routineId?: string;
};

export function sessionListParams(
  term: string,
  status?: string,
  archived?: boolean,
  routineId?: string,
): SessionListParams {
  const q = term.trim();
  const params: SessionListParams = q ? { limit: SEARCH_LIMIT, q } : { limit: LIST_LIMIT };
  if (status) params.status = status;
  if (archived) params.archived = true;
  if (routineId) params.routineId = routineId;
  return params;
}
