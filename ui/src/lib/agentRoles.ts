export type AgentRole = {
  /** Stable across renames; the editor's key and the picker's value. */
  id: string;
  name: string;
  /** The text inserted at the top of the draft. */
  prompt: string;
};

export const AGENT_ROLE_NAME_MAX = 60;
export const AGENT_ROLE_PROMPT_MAX = 32_768;
export const AGENT_ROLES_MAX = 50;

export const AGENT_ROLES_CHANGED_EVENT = "kin:roles-changed";

/** The blank line that separates the role's text from the user's own words. */
const ROLE_GAP = "\n\n";

function clamp(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join("") : value;
}

function fallbackId(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "role";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Parse the stored settings value. Never throws: bad input is no roles. */
export function parseAgentRoles(raw: string | null | undefined): AgentRole[] {
  if (!raw || !raw.trim()) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const roles: AgentRole[] = [];
  const taken = new Set<string>();
  for (const item of data) {
    if (roles.length >= AGENT_ROLES_MAX) break;
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const name = typeof row.name === "string" ? clamp(row.name.trim(), AGENT_ROLE_NAME_MAX) : "";
    const prompt = typeof row.prompt === "string" ? clamp(row.prompt, AGENT_ROLE_PROMPT_MAX) : "";
    if (!name || !prompt.trim()) continue;
    let id = typeof row.id === "string" ? row.id.trim() : "";
    if (!id || taken.has(id)) id = fallbackId(name, taken);
    taken.add(id);
    roles.push({ id, name, prompt });
  }
  return roles;
}

export function serializeAgentRoles(roles: readonly AgentRole[]): string {
  return JSON.stringify(
    roles
      .map((role) => ({
        id: role.id,
        name: clamp(role.name.trim(), AGENT_ROLE_NAME_MAX),
        prompt: clamp(role.prompt, AGENT_ROLE_PROMPT_MAX),
      }))
      .filter((role) => role.name && role.prompt.trim()),
    null,
    2,
  );
}

/** A fresh id for a role being created, unique within `roles`. */
export function newAgentRoleId(roles: readonly AgentRole[]): string {
  return fallbackId("role", new Set(roles.map((role) => role.id)));
}

/** The role's text, trimmed; empty roles are filtered at parse time. */
function roleText(role: AgentRole): string {
  return role.prompt.trim();
}

function roleSeam(rest: string): number | null {
  if (!rest.trim()) return rest.length;
  const match = rest.match(/^[ \t]*\n[ \t\n]*/);
  return match ? match[0].length : null;
}

/** True when the draft opens with this role's text, as its own paragraph. */
export function hasRole(draft: string, role: AgentRole): boolean {
  const text = roleText(role);
  if (!text) return false;
  const head = draft.replace(/^\s+/, "");
  if (!head.startsWith(text)) return false;
  return roleSeam(head.slice(text.length)) !== null;
}

export function insertRole(draft: string, role: AgentRole): string {
  const text = roleText(role);
  if (!text || hasRole(draft, role)) return draft;
  const rest = draft.replace(/^\s+/, "");
  return rest ? `${text}${ROLE_GAP}${rest}` : text;
}

export function removeRole(draft: string, role: AgentRole): string {
  const text = roleText(role);
  if (!text) return draft;
  const head = draft.replace(/^\s+/, "");
  if (!head.startsWith(text)) return draft;
  const rest = head.slice(text.length);
  const seam = roleSeam(rest);
  if (seam === null) return draft;
  const tail = rest.slice(seam);
  return tail.trim() ? tail : "";
}

/** The role whose text opens the draft, or null when it opens with none. */
export function appliedRole(draft: string, roles: readonly AgentRole[]): AgentRole | null {
  for (const role of roles) {
    if (hasRole(draft, role)) return role;
  }
  return null;
}

export function filterRoles(roles: readonly AgentRole[], query: string): AgentRole[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return roles.slice();
  return roles.filter(
    (role) =>
      role.name.toLowerCase().includes(needle) || role.prompt.toLowerCase().includes(needle),
  );
}

export function selectRole(
  draft: string,
  roles: readonly AgentRole[],
  roleId: string | null | undefined,
): string {
  let next = draft;
  for (const role of roles) next = removeRole(next, role);
  const chosen = roleId ? roles.find((role) => role.id === roleId) : undefined;
  return chosen ? insertRole(next, chosen) : next;
}
