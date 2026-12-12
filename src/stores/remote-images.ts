// Pictures from the web are not loaded unless asked: opening a document that
// links one would tell that server who opened it. The setting loads them
// everywhere; this remembers documents the reader chose to show for the rest
// of the run (the bar above the page), so a tab switch doesn't ask again.

import { writable } from 'svelte/store';

export const remoteAllowed = writable<Set<string>>(new Set());

export function allowRemoteImages(path: string | null | undefined): void {
  if (!path) return;
  remoteAllowed.update((s) => new Set(s).add(path));
}
