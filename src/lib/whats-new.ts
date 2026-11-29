// "What's new" (WhatsNew.svelte): shown once to people who update to this
// version, and re-openable from Settings → About. A short walk through
// what's new, in the reader's terms, with a picture per page
// (settings/Depiction.svelte) and, where it helps, a way to try it.
//
// A new install doesn't see it: the first-run setup (Onboarding.svelte)
// comes instead and counts this version as seen.

import type { Settings } from './settings-schema';
import { formatShortcut } from './shortcuts';

export const WHATS_NEW_VERSION = '0.9.1';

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
      id: 'open-at-line',
      title: 'Open right where you’re pointed',
      body:
        'When an assistant, a terminal or another app points at a line in one of your documents, remarkdown now opens it right there and lights the spot up for a moment. Links between your documents do the same: a link to a section opens the other document at that heading.',
      example: 'notes.md:42',
      depiction: 'open-at-line',
    },
    {
      id: 'go-to',
      title: 'Go to a line or a heading',
      body: `Press ${formatShortcut('Ctrl+G')}, or right-click the page and choose Go to…. Type a line number, a range like 40-55, or a few letters of a heading, then press Enter.`,
      depiction: 'go-to',
      action: 'go-to',
    },
    {
      id: 'copy-spot',
      title: 'Point at a spot to share it',
      body:
        'Right-click a paragraph, or some text you’ve selected, and choose Copy link to this spot. You get the document and its lines, ready to paste to an assistant or a colleague, so they know exactly where you mean.',
      example: 'notes.md:42-48',
      depiction: 'copy-spot',
    },
    {
      id: 'line-numbers',
      title: 'Line numbers, only when you want them',
      body:
        'The page stays a page: no numbers down the side. If you’d like to see them, turn this on and the lines appear faintly beside the paragraph you point at. It’s in Settings → Reading too.',
      depiction: 'source-lines',
      action: 'line-numbers',
    },
  ];
}

export const WHATS_NEW_PAGES = whatsNewPages();

// The rest of this version, in a line, under the last page.
export const ALSO_NEW =
  'Also in 0.9.1: remarkdown runs on Mac and Linux, documents you double-click open faster, and a round of security fixes.';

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
