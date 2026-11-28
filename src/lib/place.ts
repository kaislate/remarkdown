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
  return [];
}

export const WASH_MS = 1600;
const washTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

// The "you are here" mark (place.css): on, then off again after WASH_MS.
export function washBlocks(els: HTMLElement[]): void {
  for (const el of els) {
    const prev = washTimers.get(el);
    if (prev) clearTimeout(prev);
    el.classList.remove('rmd-arrived');
    void el.offsetWidth; // restart the fade
    el.classList.add('rmd-arrived');
    washTimers.set(el, setTimeout(() => {
      el.classList.remove('rmd-arrived');
      washTimers.delete(el);
    }, WASH_MS));
  }
}

// Glide to the place and mark it. False when the page has nothing there.
export function goToPlace(root: Element, place: Place): boolean {
  const els = findPlace(root, place);
  if (els.length === 0) return false;
  jumpToSection(els[0]);
  washBlocks(els);
  return true;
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
// counted on — and says how to get there once editing is done.
export function applyPendingPlace(session: DocSession, root: Element): void {
  const place = session.pendingPlace;
  if (!place) return;
  session.pendingPlace = null;
  if (get(session.editMode)) {
    addToast({
      kind: 'info',
      message: `This document is being edited. When you're done, use Go to… (${formatShortcut('Ctrl+G')}) for ${describe(place)}.`,
    });
    return;
  }
  if (!goToPlace(root, place) && place.kind === 'fragment') {
    addToast({ kind: 'info', message: `Couldn't find ${describe(place)} in this document.` });
  }
}
