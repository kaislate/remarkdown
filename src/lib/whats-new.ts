// "What's new" (WhatsNew.svelte): shown once to people who update to this
// version, and re-openable from Settings → About. A short walk through
// what's new, in the reader's terms, with a picture per page
// (settings/Depiction.svelte) and, where it helps, a way to try it.
//
// A new install doesn't see it: the first-run setup (Onboarding.svelte)
// comes instead and counts this version as seen.

import type { Settings } from './settings-schema';

export const WHATS_NEW_VERSION = '0.9.2';

export interface WhatsNewPage {
  id: string;
  title: string;
  body: string;
  // What it looks like in practice, shown as a small code chip.
  example?: string;
  depiction: string;
  // 'go-to': a button that opens Go to…; 'line-numbers': the setting's switch.
  action?: 'go-to' | 'line-numbers';
}

// Built when shown, so shortcuts read the way this computer spells them.
export function whatsNewPages(): WhatsNewPage[] {
  return [
    {
      id: 'opens-sooner',
      title: 'Opens sooner',
      body:
        'The window now appears only when it is ready, so there is no white flash, and the splash leaves as soon as your document is on screen. A document you double-click is read while the app is still loading its settings, and maths or code colouring is fetched only when a document actually has some.',
      depiction: 'splash',
    },
    {
      id: 'tabs-sleep',
      title: 'Tabs you are not using go to sleep',
      body:
        'Past a handful of open documents, the ones you have not looked at in a while let go of their page, annotations and file watcher. Their tab stays exactly where it was, and switching back to one reads it again. Long sessions stay light without losing your place.',
      depiction: 'restore',
    },
  ];
}

export const WHATS_NEW_PAGES = whatsNewPages();

// The rest of this version, in a line, under the last page.
export const ALSO_NEW =
  'Also in 0.9.2: smoother scrolling, saves that no longer stall the window, updated dependencies, and an MIT license.';

// -1, 0 or 1, comparing dotted version numbers part by part ("v" ignored,
// missing parts are 0, an empty version is older than any other).
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/i, '').split('.').filter(Boolean).map((p) => parseInt(p, 10) || 0);
  const pa = parts(a);
  const pb = parts(b);
  if (pa.length === 0 || pb.length === 0) return pa.length === pb.length ? 0 : pa.length === 0 ? -1 : 1;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

// Someone who already uses remarkdown (they've been through the first-run
// setup) and hasn't seen this version's notes yet.
export function shouldShowWhatsNew(s: Settings): boolean {
  return s.onboardingCompleted && compareVersions(s.whatsNewSeen, WHATS_NEW_VERSION) < 0;
}
