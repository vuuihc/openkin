export const MAX_TITLE_CHARS = 256;
export const MAX_BODY_BYTES = 32 * 1024;

export type PublishWords = {
  title: string;
  body: string;
};

/** The i18n key for why these words cannot be sent, or "" when they can. */
export function publishWordsRefusal(words: PublishWords): string {
  if (words.title.trim().length === 0) return "publish.needsTitle";
  if (bodyBytes(words.body) > MAX_BODY_BYTES) return "publish.bodyTooLong";
  return "";
}

export function bodyBytes(body: string): number {
  return new TextEncoder().encode(body).length;
}
