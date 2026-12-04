export type RepoLink = {
  /** The name to show: `owner/name` for a repository, the whole string otherwise. */
  label: string;
  /** Where to open it, or "" when this console cannot. */
  href: string;
};

export function repoLink(canonical: string | null | undefined): RepoLink | null {
  const value = (canonical ?? "").trim();
  if (!value) {
    return null;
  }
  const [host, ...rest] = value.split("/");
  const slug = rest.join("/");
  if (host.toLowerCase() !== "github.com" || !slug) {
    return { label: value, href: "" };
  }
  return { label: slug, href: `https://github.com/${slug}` };
}
