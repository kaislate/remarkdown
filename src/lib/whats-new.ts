// "What's new" (WhatsNew.svelte): shown once to people who update to this
// version, and re-openable from Settings → About. A short walk through
// what's new, in the reader's terms, with a picture per page
// (settings/Depiction.svelte) and, where it helps, a way to try it.
//
// A new install doesn't see it: the first-run setup (Onboarding.svelte)
// comes instead and counts this version as seen.

import type { Settings } from './settings-schema';
import { formatShortcut } from './shortcuts';

export const WHATS_NEW_VERSION = '0.10.0';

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
      id: 'new-save',
      title: 'New, Save and Save As',
      body:
        `Start a page from the menu or with ${formatShortcut('Ctrl+N')}. It is kept safe in remarkdown until you choose a name and a place with Save (${formatShortcut('Ctrl+S')}) or Save As (${formatShortcut('Ctrl+Shift+S')}) - and if the app closes first, it opens again next time. Prefer to save by hand? Turn off "Save edits automatically" in Settings.`,
      depiction: 'autosave',
    },
    {
      id: 'history',
      title: 'A history of every document',
      body:
        "Saves are kept in the document's history - all the recent ones, then one a day for a month, and any you pin for good. Menu → Version history shows them as a timeline: see what changed and bring an earlier version back. What was there before is kept too, so going back can be undone.",
      depiction: 'history',
    },
    {
      id: 'packages',
      title: 'Share a document with everything it needs',
      body:
        'Menu → Export as package… puts the document, its annotations, its pictures and the notes it embeds into one .remd file. Opening one unpacks it beside the package, into remarkdown, or wherever you choose (Settings → Files), and every link still works.',
      example: 'Trip notes.remd',
      depiction: 'remd-open',
    },
  ];
}

export const WHATS_NEW_PAGES = whatsNewPages();

// The rest of this version, in a line, under the last page.
export const ALSO_NEW =
  `Also in 0.10.0: Commands… (${formatShortcut('Ctrl+P')}) reaches every action by name, and opening a .remd package checks every file it holds before anything is written.`;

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
