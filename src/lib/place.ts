// A place in a document to land on: some of its source lines (from
// `notes.md:42` on the command line, or Go to…), or the part after '#' in
// a link from another document. A tab keeps the place it was opened at
// (session.pendingPlace) until its page is on screen; then the page glides
// there and what it lands on is washed in highlight colour for a moment, so
// it's plain where "line 42" is without the reader ever seeing a number.

import { get, writable } from 'svelte/store';
import type { DocSession } from '../stores/sessions';
import { addToast } from '../stores/toasts';
import { formatShortcut } from './shortcuts';
import { elementsForLines } from './source-lines';
import { jumpToSection } from './section-jump';
import { MAX_FRAGMENT } from './link-action';

export type Place = { kind: 'lines'; start: number; end: number } | { kind: 'fragment'; text: string };

// `133`, `133-140`, `133–140`, `L133`, `L133-L140`, `133:7` (a column,
// ignored). One to seven digits, never 0; a backwards range is the same
// lines.
const LINES_RE = /^l?([1-9]\d{0,6})(?:\s*[-–—]\s*l?([1-9]\d{0,6})|:\d{1,7})?$/i;

export function parseLines(text: string): { start: number; end: number } | null {
  const m = LINES_RE.exec(text.trim());
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

// The blocks a place stands for on `root` (the article), first one first.
export function findPlace(root: Element, place: Place): HTMLElement[] {
  if (place.kind === 'lines') return elementsForLines(root, place.start, place.end);
  return findFragment(root, place.text);
}

// A heading's name in a link, the way GitHub writes it: lower case,
// punctuation dropped, each space a hyphen ("Café & más!" → "café--más").
export function headingSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

// What the part after '#' in a link points at on `root`, the page: an
// element of the page with that id (footnotes), else a heading by its slug
// (a repeated heading is name-1, name-2, … as on GitHub), else source lines
// written L42 or L42-L50. The text comes from a document, so it is only
// ever compared with what's on the page, never put into a selector, and
// nothing outside `root` is looked at.
export function findFragment(root: Element, text: string): HTMLElement[] {
  if (!text || text.length > MAX_FRAGMENT) return [];
  for (const el of root.querySelectorAll<HTMLElement>('[id]')) {
    if (el.id === text) return [el];
  }
  const want = headingSlug(text);
  if (want) {
    const seen = new Map<string, number>();
    for (const h of root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')) {
      // An embedded note's headings are not this document's (and would
      // throw off the duplicate numbering).
      if (h.closest('[data-embed-root]')) continue;
      const base = headingSlug(h.textContent ?? '');
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      if ((n === 0 ? base : `${base}-${n}`) === want) return [h];
    }
  }
  const lines = /^L/i.test(text) ? parseLines(text) : null;
  return lines ? elementsForLines(root, lines.start, lines.end) : [];
}

// The headings whose text contains `text` (any case), in page order, for
// Go to…: what someone types is a few letters of a heading, not its slug.
export function matchingHeadings(root: Element, text: string, limit = 6): HTMLElement[] {
  const want = text.trim().toLowerCase();
  if (!want) return [];
  const out: HTMLElement[] = [];
  for (const h of root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')) {
    if (h.closest('[data-embed-root]')) continue;
    if ((h.textContent ?? '').toLowerCase().includes(want)) out.push(h);
    if (out.length >= limit) break;
  }
  return out;
}

// Glide to these blocks and mark them.
export function goToBlocks(els: HTMLElement[]): boolean {
  if (els.length === 0) return false;
  jumpToSection(els[0]);
  washBlocks(els);
  return true;
}

// A link to '#something' on this page. An element with that id (a
// footnote, and back) is gone to as before; a heading or lines are
// marked on arrival like any other place.
export function goToFragment(root: Element, text: string): boolean {
  const els = findFragment(root, text);
  if (els.length === 0) return false;
  jumpToSection(els[0]);
  if (els[0].id !== text) washBlocks(els);
  return true;
}

export const WASH_MS = 1600;
const washTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

// The "you are here" mark (place.css): on, then off again after WASH_MS.
export function washBlocks(els: HTMLElement[]): void {
  for (const el of els) el.classList.remove('rmd-arrived');
  // One layout read restarts every fade (one per block would stall a long
  // range: a document can link to #L1-L9999999).
  if (els.length) void els[0].offsetWidth;
  for (const el of els) {
    const prev = washTimers.get(el);
    if (prev) clearTimeout(prev);
    el.classList.add('rmd-arrived');
    washTimers.set(el, setTimeout(() => {
      el.classList.remove('rmd-arrived');
      washTimers.delete(el);
    }, WASH_MS));
  }
}

// Glide to the place and mark it. False when the page has nothing there.
export function goToPlace(root: Element, place: Place): boolean {
  return goToBlocks(findPlace(root, place));
}

// Bumped whenever a tab is given a place to go to; the Viewer applies it
// once that tab's page is showing.
export const placeRequests = writable(0);

export function requestPlace(session: DocSession, place: Place): void {
  session.pendingPlace = place;
  placeRequests.update((n) => n + 1);
}

function describe(place: Place): string {
  if (place.kind === 'fragment') return `“${place.text}”`;
  return place.start === place.end ? `line ${place.start}` : `lines ${place.start}–${place.end}`;
}

// Called by the Viewer when `session`'s page is on screen. A tab that's
// being edited stays where it is — the editor isn't the page the lines were
// counted on — and says how to get there once editing is done. True when
// the page moved; false otherwise, and then the tab's own position (which
// was held back for the place) is the caller's to put back.
export function applyPendingPlace(session: DocSession, root: Element): boolean {
  const place = session.pendingPlace;
  if (!place) return false;
  session.pendingPlace = null;
  if (get(session.editMode)) {
    addToast({
      kind: 'info',
      message: `This document is being edited. When you're done, use Go to… (${formatShortcut('Ctrl+G')}) for ${describe(place)}.`,
    });
    return false;
  }
  if (goToPlace(root, place)) return true;
  if (place.kind === 'fragment') {
    addToast({ kind: 'info', message: `Couldn't find ${describe(place)} in this document.` });
  }
  return false;
}
