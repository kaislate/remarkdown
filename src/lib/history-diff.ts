// Line diff for the version preview, using jsdiff (pure JS, no innerHTML,
// so it runs under the app's CSP).

import { diffLines } from 'diff';

export interface DiffLine {
  kind: 'same' | 'add' | 'remove';
  text: string;
}

export interface DiffSummary {
  added: number;
  removed: number;
}

function splitPart(value: string): string[] {
  const lines = value.split('\n');
  // diffLines ends every chunk with a newline; the last empty piece is the
  // newline itself, not a line of its own.
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// How long a comparison may take before it gives up. It runs on the page's
// own thread, and a history can hold two very different, very large
// versions (or one planted in a shared folder).
export const DIFF_TIMEOUT_MS = 1500;

// null when the two are too different to compare in time.
export function diffLinesFor(before: string, after: string, timeout = DIFF_TIMEOUT_MS): DiffLine[] | null {
  const parts = diffLines(before, after, { timeout });
  if (!parts) return null;
  const out: DiffLine[] = [];
  for (const part of parts) {
    const kind: DiffLine['kind'] = part.added ? 'add' : part.removed ? 'remove' : 'same';
    for (const text of splitPart(part.value)) out.push({ kind, text });
  }
  return out;
}

export function summarizeDiff(lines: DiffLine[]): DiffSummary {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === 'add') added += 1;
    else if (l.kind === 'remove') removed += 1;
  }
  return { added, removed };
}

// Collapse long runs of unchanged lines so the preview shows what changed
// with a little context around it.
export function collapseContext(lines: DiffLine[], context = 3): DiffLine[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.kind === 'same') return;
    const from = Math.max(0, i - context);
    const to = Math.min(lines.length - 1, i + context);
    for (let j = from; j <= to; j += 1) keep[j] = true;
  });
  const out: DiffLine[] = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (skipped > 0) {
        out.push({ kind: 'same', text: `… ${skipped} unchanged line${skipped === 1 ? '' : 's'} …` });
        skipped = 0;
      }
      out.push(l);
    } else {
      skipped += 1;
    }
  });
  if (skipped > 0) {
    out.push({ kind: 'same', text: `… ${skipped} unchanged line${skipped === 1 ? '' : 's'} …` });
  }
  return out;
}
