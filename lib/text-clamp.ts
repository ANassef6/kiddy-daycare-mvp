export const LONG_TEXT_DISPLAY_LIMIT = 200;

export type ClampedText = {
  clamped: string;
  truncated: boolean;
};

export function clampLongText(text: unknown, limit: number = LONG_TEXT_DISPLAY_LIMIT): ClampedText {
  const value = String(text ?? "");
  const max = Math.max(1, Math.floor(limit));
  if (value.length <= max) return { clamped: value, truncated: false };
  let cut = value.slice(0, max);
  const lastSpace = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("\n"), cut.lastIndexOf("\t"));
  if (lastSpace > Math.floor(max * 0.6)) cut = cut.slice(0, lastSpace);
  return { clamped: `${cut.trimEnd()}…`, truncated: true };
}
