export const LINK_MESSAGE = "Use a link starting with http:// or https://";

/** True for web links only; anything else (javascript:, data:, ...) must never be rendered as an anchor. */
export const isWebLink = (value: string) => /^https?:\/\//i.test(value);

/** An error for a link being typed, or null. A link equal to the stored one is not flagged, because the server accepts it. */
export function linkError(value: string, stored = ""): string | null {
  return value === "" || value === stored || /^https?:\/\/\S+$/i.test(value) ? null : LINK_MESSAGE;
}
