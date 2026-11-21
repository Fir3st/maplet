/**
 * Label line wrapping for the glyph atlas (TEXT-10).
 *
 * Font shaping stays in the backend: the caller measures candidates with the
 * same Canvas context that later rasterizes the text, and this module only
 * decides where lines break. Widths and measurements share one unit (device
 * pixels), so wrapping is unaffected by the CSS/device pixel ratio split.
 */

/** Measures one candidate line in the same unit as `maxWidth`. */
export type TextMeasure = (text: string) => number;

/**
 * Wraps explicit lines so no line is wider than `maxWidth`.
 *
 * An explicit break stays a break, including an empty line. An overlong line
 * breaks after the last whitespace that fits; when a single token is wider than
 * the whole width, it breaks between code points so no surrogate pair is
 * halved. A non-positive or non-finite width returns the input lines unchanged.
 */
export function wrapTextLines(
  lines: readonly string[],
  maxWidth: number,
  measure: TextMeasure,
): string[] {
  if (!Number.isFinite(maxWidth) || maxWidth <= 0) return lines.slice();
  const wrapped: string[] = [];
  for (const line of lines) {
    if (line.length === 0 || measure(line) <= maxWidth) {
      wrapped.push(line);
      continue;
    }
    wrapLine(line, maxWidth, measure, wrapped);
  }
  return wrapped;
}

function wrapLine(line: string, maxWidth: number, measure: TextMeasure, out: string[]): void {
  let rest = line;
  while (rest.length > 0) {
    if (measure(rest) <= maxWidth) {
      out.push(rest);
      return;
    }
    // The widest prefix that fits, found in code-point units so a split never
    // cuts a surrogate pair (emoji, supplementary CJK characters).
    const characters = Array.from(rest);
    let low = 0;
    let high = characters.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (measure(characters.slice(0, middle).join('')) <= maxWidth) low = middle;
      else high = middle - 1;
    }
    // One code point per line keeps progress even when a glyph alone is wider
    // than maxWidth (a tiny positive width, for example).
    const prefix = characters.slice(0, Math.max(1, low)).join('');
    const breakAt = lastWhitespace(prefix);
    if (breakAt > 0) {
      const piece = prefix.slice(0, breakAt).trimEnd();
      if (piece.length > 0) out.push(piece);
      rest = rest.slice(breakAt).replace(/^\s+/u, '');
    } else {
      out.push(prefix);
      rest = rest.slice(prefix.length);
    }
  }
}

function lastWhitespace(text: string): number {
  for (let index = text.length - 1; index >= 0; index--) {
    if (/\s/u.test(text[index]!)) return index;
  }
  return -1;
}
