// "What's new" (WhatsNew.svelte): shown once to people who update to this
// version, and re-openable from Settings → About. A short walk through
// what's new, in the reader's terms, with a picture per page
// (settings/Depiction.svelte) and, where it helps, a way to try it.
//
// A new install doesn't see it: the first-run setup (Onboarding.svelte)
// comes instead and counts this version as seen.

import type { Settings } from './settings-schema';

export const WHATS_NEW_VERSION = '0.9.3';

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
      id: 'notes-for-ai',
      title: 'Notes an assistant can read and answer',
      body:
        'Your marks now say where they are in the file, and keep an author, status, tags or a reply if a tool adds them - nothing is dropped on save. Copy for AI (right-click) hands a passage, its place and its notes to any assistant as one prompt, and the re.marks panel can export the whole set as a review file and read one back.',
      depiction: 'marginalia',
    },
    {
      id: 'cli-mcp',
      title: 'A command line, and an MCP server',
      body:
        'The console build (Settings → About → Command-line & AI tools) runs remarkdown-cli --annotations notes.md to list what is marked, and --mcp to let an AI IDE session read and answer your notes through the Model Context Protocol. It is downloaded from this release and signature-checked before it is saved.',
      depiction: 'updates',
    },
  ];
}

export const WHATS_NEW_PAGES = whatsNewPages();

// The rest of this version, in a line, under the last page.
export const ALSO_NEW =
  'Also in 0.9.3: annotations are never overwritten quietly when another program changes them, and the Rust dependencies were updated past their advisories.';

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
