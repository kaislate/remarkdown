// Where things on the page came from in the file. The renderer stamps each
// block with the source lines it was made from, `data-src="start-end"`
// (1-based, inclusive; MarkdownRenderer.ts). The numbers come from the
// parser, never from the document: markdown-it runs with html off, so no
// document can write a data-src of its own.
//
// Readers never see these unless they ask (Go to…, Copy link to this spot,
// "Show source lines on hover"); they are how an outside reference such as
// `notes.md:133-140` finds its place on the page.

export type Lines = [number, number];

const SRC_RE = /^([1-9]\d{0,6})-([1-9]\d{0,6})$/;

export function parseSrc(el: Element): Lines | null {
  const m = SRC_RE.exec(el.getAttribute('data-src') ?? '');
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a <= b ? [a, b] : null;
}

const overlaps = ([a, b]: Lines, start: number, end: number) => a <= end && b >= start;

// The outermost stamped elements under `container` that overlap the lines.
function outermost(container: Element, start: number, end: number): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const el of container.querySelectorAll<HTMLElement>('[data-src]')) {
    const lines = parseSrc(el);
    if (!lines || !overlaps(lines, start, end)) continue;
    // Page order: anything inside a block kept already comes straight
    // after it, so only the last one kept can hold this one.
    if (out.length > 0 && out[out.length - 1].contains(el)) continue;
    out.push(el);
  }
  return out;
}

// The blocks that show lines start..end. A single block that is only partly
// in the range is narrowed to the parts that are (a list → its items), so
// line 6 is the bullet on line 6, not the whole list. A line between blocks
// (a blank one) or past the end lands on the block that starts closest
// before it in the file — not the last one on the page, as footnotes are
// drawn at the bottom whatever line they were written on. Empty only when
// the page has no stamped blocks.
export function elementsForLines(root: Element, start: number, end: number): HTMLElement[] {
  let found = outermost(root, start, end);
  while (found.length === 1) {
    const only = found[0];
    const lines = parseSrc(only)!;
    if (lines[0] >= start && lines[1] <= end) break;
    const inner = outermost(only, start, end);
    if (inner.length === 0) break;
    found = inner;
  }
  if (found.length > 0) return found;

  let before: HTMLElement | null = null;
  let beforeStart = 0;
  let first: HTMLElement | null = null;
  let firstStart = Infinity;
  for (const el of root.querySelectorAll<HTMLElement>('[data-src]')) {
    const lines = parseSrc(el);
    if (!lines) continue;
    if (lines[0] < firstStart) [first, firstStart] = [el, lines[0]];
    // `>=`: of a block and the first thing inside it, the inner one.
    if (lines[0] <= start && lines[0] >= beforeStart) [before, beforeStart] = [el, lines[0]];
  }
  const pick = before ?? first;
  return pick ? [pick] : [];
}

// The lines of the block `el` is in, or null outside any (or at the root).
export function linesOf(el: Node | null, root: Element): Lines | null {
  const start = el && (el.nodeType === Node.ELEMENT_NODE ? (el as Element) : el.parentElement);
  const block = start?.closest('[data-src]');
  if (!block || block === root || !root.contains(block)) return null;
  return parseSrc(block);
}

// The lines a selection runs over, first line of its start to last of its end.
export function linesOfRange(range: Range, root: Element): Lines | null {
  const a = linesOf(range.startContainer, root);
  const b = linesOf(range.endContainer, root);
  if (!a || !b) return a ?? b;
  return [Math.min(a[0], b[0]), Math.max(a[1], b[1])];
}

// How tools write a place in a file: `path:4`, or `path:4-9`.
export function formatSpot(path: string, [a, b]: Lines): string {
  return a === b ? `${path}:${a}` : `${path}:${a}-${b}`;
}
