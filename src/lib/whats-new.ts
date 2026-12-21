// "What's new" (WhatsNew.svelte): shown once to people who update to this
// version, and re-openable from Settings → About. A short walk through
// what's new, in the reader's terms, with a picture per page
// (settings/Depiction.svelte) and, where it helps, a way to try it.
//
// A new install doesn't see it: the first-run setup (Onboarding.svelte)
// comes instead and counts this version as seen.

import type { Settings } from './settings-schema';
import { formatShortcut } from './shortcuts';

export const WHATS_NEW_VERSION = '0.9.5';

export interface WhatsNewPage {
  id: string;
  title: string;
  body: string;
  // What it looks like in practice, shown as a small code chip.
  example?: string;
  depiction: string;
  // 'go-to': a button that opens Go to…; 'line-numbers': the hover
  // setting's switch; 'edit-line-numbers' / 'line-numbers-side': a choice
  // between that setting's options.
  action?: 'go-to' | 'line-numbers' | 'edit-line-numbers' | 'line-numbers-side';
}

// Built when shown, so shortcuts read the way this computer spells them.
export function whatsNewPages(): WhatsNewPage[] {
  return [
    {
      id: 'edit-line-numbers',
      title: 'Line numbers while you edit',
      body:
        `Press ${formatShortcut('Ctrl+E')} to edit and the line you're on is numbered, with the ten above and below it fading out as they get further away. They are the lines of the file itself, so a line someone mentions ("see line 42") is easy to find. Choose Always to number every line, in reading mode too.`,
      depiction: 'edit-line-numbers',
      action: 'edit-line-numbers',
    },
    {
      id: 'line-numbers-side',
      title: 'On the left, or the right',
      body: 'The numbers sit in a column beside the text. Put it on whichever side you like.',
      depiction: 'line-numbers-side',
      action: 'line-numbers-side',
    },
  ];
}

export const WHATS_NEW_PAGES = whatsNewPages();

// The rest of this version, in a line, under the last page.
export const ALSO_NEW = 'Both are in Settings → Reading, under Line numbers while editing.';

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
