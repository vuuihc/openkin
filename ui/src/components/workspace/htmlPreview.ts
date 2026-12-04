import { fileExtension } from "./workspacePreview";

export const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

const PASSIVE_ELEMENTS = new Set(
  "html head body title meta style div span p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd section article aside header footer main nav figure figcaption table caption colgroup col thead tbody tfoot tr th td blockquote pre code em strong b i u s small sub sup mark br hr img address cite q abbr dfn kbd samp var time wbr ruby rt rp bdi bdo".split(
    " ",
  ),
);

const GLOBAL_ATTRIBUTES = new Set(["class", "id", "title", "lang", "dir", "hidden", "style"]);

/** Element-specific attributes that are values, not references. */
const ELEMENT_ATTRIBUTES: Record<string, Set<string>> = {
  img: new Set(["src", "alt", "width", "height"]),
  col: new Set(["span"]),
  colgroup: new Set(["span"]),
  ol: new Set(["start", "reversed", "type"]),
  li: new Set(["value"]),
  td: new Set(["colspan", "rowspan", "scope"]),
  th: new Set(["colspan", "rowspan", "scope"]),
  time: new Set(["datetime"]),
};

const HARMLESS_HTTP_EQUIV = new Set(["content-type", "default-style", "x-ua-compatible"]);

const DATA_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/avif",
  "image/x-icon",
  "image/vnd.microsoft.icon",
]);

/** Case-insensitive `.html` / `.htm`. */
export function isHtmlPath(path: string): boolean {
  const ext = fileExtension(path);
  return ext === "html" || ext === "htm";
}

function cssIsPassive(css: string): boolean {
  if (css.includes("\\")) return false;
  if (/@import/i.test(css)) return false;
  if (/url\s*\(/i.test(css)) return false;
  if (/image-set\s*\(/i.test(css)) return false;
  return true;
}

function isDataImage(value: string): boolean {
  const match = /^data:([^,]*),([\s\S]*)$/i.exec(value.trim());
  if (!match) return false;
  const parts = match[1].split(";");
  const mime = parts[0].trim().toLowerCase();
  if (!DATA_IMAGE_TYPES.has(mime)) return false;
  if (parts.length !== 2 || parts[1].trim().toLowerCase() !== "base64") return false;
  const payload = match[2];
  return payload.length > 0 && payload.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(payload);
}

function metaIsPassive(element: Element): boolean {
  const equiv = element.getAttribute("http-equiv");
  return equiv !== null && HARMLESS_HTTP_EQUIV.has(equiv.trim().toLowerCase());
}

function sanitizeAttributes(element: Element): void {
  const name = element.localName;
  const specific = ELEMENT_ATTRIBUTES[name];
  for (const attribute of Array.from(element.attributes)) {
    const attributeName = attribute.name.toLowerCase();
    const allowed = GLOBAL_ATTRIBUTES.has(attributeName) || specific?.has(attributeName);
    if (!allowed) {
      element.removeAttribute(attribute.name);
      continue;
    }
    if (attributeName === "style" && !cssIsPassive(attribute.value)) {
      element.removeAttribute(attribute.name);
      continue;
    }
    if (attributeName === "src" && !isDataImage(attribute.value)) {
      element.removeAttribute(attribute.name);
      continue;
    }
    if (
      (attributeName === "width" || attributeName === "height") &&
      !/^\d{1,5}$/.test(attribute.value.trim())
    ) {
      element.removeAttribute(attribute.name);
    }
  }
}

function sanitizeDocument(doc: Document): void {
  for (const element of Array.from(doc.querySelectorAll("*"))) {
    if (!PASSIVE_ELEMENTS.has(element.localName)) {
      element.remove();
      continue;
    }
    sanitizeAttributes(element);
    if (element.localName === "style" && !cssIsPassive(element.textContent ?? "")) {
      element.remove();
    } else if (element.localName === "meta" && !metaIsPassive(element)) {
      element.remove();
    } else if (element.localName === "img" && !element.hasAttribute("src")) {
      // A source whose URL did not validate is not worth an empty frame.
      element.remove();
    }
  }
}

export function buildPreviewDocument(source: string): string {
  const doc = new DOMParser().parseFromString(source, "text/html");
  sanitizeDocument(doc);

  const csp = doc.createElement("meta");
  csp.setAttribute("http-equiv", "Content-Security-Policy");
  csp.setAttribute("content", PREVIEW_CSP);
  doc.head.insertBefore(csp, doc.head.firstChild);

  return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
}

export function previewDocumentIsEmpty(doc: string): boolean {
  const parsed = new DOMParser().parseFromString(doc, "text/html");
  const body = parsed.body;
  if (!body) return true;
  if (body.querySelector("img")) return false;
  const clone = body.cloneNode(true) as HTMLElement;
  for (const element of Array.from(clone.querySelectorAll("style, script, template"))) {
    element.remove();
  }
  return (clone.textContent ?? "").trim() === "";
}
