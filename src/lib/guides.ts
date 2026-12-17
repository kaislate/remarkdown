// "Saving, versions & packages": a walk-through of New / Save / Save As,
// unsaved documents coming back, version history and .remd packages. Shown
// in the same dialog as What's new (WhatsNew.svelte), opened from the menu
// and Commands…. Each page can offer a way to try it there and then.

import { formatShortcut } from './shortcuts';

export type GuideAction = 'new-document' | 'save-as' | 'history' | 'export-package' | 'autosave';

export interface GuidePage {
  id: string;
  title: string;
  body: string;
  // What it looks like in practice, shown as a small code chip.
  example?: string;
  depiction: string;
  action?: GuideAction;
}

export const SAVING_GUIDE_TITLE = 'Saving, versions & packages';

// Built when shown, so shortcuts read the way this computer spells them.
export function savingGuidePages(): GuidePage[] {
  return [
    {
      id: 'new',
      title: 'Start a new document',
      body: `Menu → New document, or ${formatShortcut('Ctrl+N')}, opens a blank page ready to type. Until you give it a name it is kept inside remarkdown, so it can never write over a file of yours.`,
      depiction: 'new-doc',
      action: 'new-document',
    },
    {
      id: 'save',
      title: 'Save and Save As',
      body: `Save (${formatShortcut('Ctrl+S')}) writes your changes to the document. Save As (${formatShortcut('Ctrl+Shift+S')}) asks for a name and a place, and a type: a Markdown document (.md), which the tab then moves to with its annotations, or a remarkdown package (.remd). Export as Markdown… makes a plain copy of the text and leaves the tab where it is.`,
      example: 'Plan.md  ·  Plan.remd',
      depiction: 'autosave',
      action: 'save-as',
    },
    {
      id: 'autosave',
      title: 'Saved as you go',
      body: 'While you edit, changes are written after a short pause. Prefer to save only when you say so? Turn off "Save edits automatically" here or in Settings → Files: changes are then written when you Save, leave the editor or switch tabs.',
      depiction: 'autosave',
      action: 'autosave',
    },
    {
      id: 'recover',
      title: 'Unsaved work comes back',
      body: 'A new document you haven\'t saved yet is never lost. If remarkdown closes - or the computer does - it opens again next time, ready for Save As. Close one you don\'t want and choose "Discard it".',
      depiction: 'restore',
    },
    {
      id: 'history',
      title: 'Every document keeps its history',
      body: 'Each save is kept as a version: all the recent ones, then one a day for a month, and any you pin for good. Menu → Version history shows them as a timeline: see what changed, and bring an earlier version back. The text it replaces is kept too, so that can be undone.',
      depiction: 'history',
      action: 'history',
    },
    {
      id: 'remd',
      title: 'What is a .remd file?',
      body: 'A package: one file holding a document with its annotations, the pictures and files it links to, and the notes it embeds. Send it to someone and nothing goes missing. Opening one unpacks it - beside the package, inside remarkdown, or where you choose (Settings → Files) - after checking every file it holds.',
      example: 'Trip notes.remd',
      depiction: 'remd-open',
      action: 'export-package',
    },
  ];
}
