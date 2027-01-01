/** Parse single-line, comma-separated, or pasted multi-line checklist input. */

export interface ParsedChecklistInput {
  items: string[];
  looksNumbered: boolean;
}

const CHECKBOX_PREFIX_RE = /^\s*(?:[-*+•–—·]\s+|\d+[.)]\s+)?\[[ xX]?\]\s*/;
const NUMBERED_PREFIX_RE = /^\s*\d+[.)]\s+/;
const LEADING_BULLET_RE = /^[\s\-*+•–—·>☐☑✓✔○●◦▪▫▸▹]+/;

function stripChecklistPrefix(line: string): string {
  let cleaned = line;
  if (CHECKBOX_PREFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(CHECKBOX_PREFIX_RE, "");
  } else if (NUMBERED_PREFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(NUMBERED_PREFIX_RE, "");
  } else {
    cleaned = cleaned.replace(LEADING_BULLET_RE, "");
  }
  return cleaned.trim();
}

export function parseChecklistInput(raw: string): ParsedChecklistInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { items: [], looksNumbered: false };
  }

  // Multi-line input: treat each non-empty line as one item and preserve commas inside lines (e.g. $15,167.00).
  if (/[\r\n]/.test(trimmed)) {
    const lines = trimmed
      .split(/\r?\n+/)
      .map((line) => line.trim())
      .filter(Boolean);

    const looksNumbered = lines.length >= 2 && lines.every((line) => NUMBERED_PREFIX_RE.test(line));
    const items = lines.map(stripChecklistPrefix).filter(Boolean);
    return { items, looksNumbered };
  }

  // Single-line checkbox or numbered item: keep intact instead of splitting on commas.
  if (CHECKBOX_PREFIX_RE.test(trimmed) || NUMBERED_PREFIX_RE.test(trimmed)) {
    const cleaned = stripChecklistPrefix(trimmed);
    return { items: cleaned ? [cleaned] : [], looksNumbered: false };
  }

  // Single-line input: split on commas, except commas between digits (e.g. $15,167.00).
  const stripped = trimmed.replace(LEADING_BULLET_RE, "").trim();
  if (!stripped) {
    return { items: [], looksNumbered: false };
  }
  const items = stripped
    .split(/(?<!\d),|,(?!\d)/)
    .map((s) => s.trim())
    .filter(Boolean);
  return { items, looksNumbered: false };
}
