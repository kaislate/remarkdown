// The app's own right-click menu (AppContextMenu.svelte). The browser's
// menu never shows; what the app offers depends on where the click was:
//
//   reader mode    copy (with a selection), copy link to this spot,
//                  leave reader mode
//   text field     cut / copy / paste / select all
//   the editor     cut / copy / paste / select all, done editing
//   a link         copy link address (go to section, for links inside)
//   selected text  copy, copy link to this spot, highlight, add a re.mark,
//                  select all
//   the page       undo / redo (annotations), edit, reader mode, go to…,
//                  show in folder, copy path, copy link to this spot,
//                  select all
//   anything else  (buttons, panels) nothing
//
// Menus that belong to a particular thing — a highlight, a drawing, a tab,
// a recent file — still come first; this is everything else.
import { formatShortcut, redoShortcut } from './shortcuts';
import type { ContextMenuEntry } from '../components/ContextMenu.svelte';

export type ClickKind = 'field' | 'editor' | 'link' | 'page' | 'chrome';

export interface ClickContext {
  kind: ClickKind;
  readerMode: boolean;
  // Text selected where the click was (in the field, editor or page).
  hasSelection: boolean;
  // A field that can't be typed into.
  readOnly?: boolean;
  href?: string;
  // The open document's file, if any.
  path?: string;
  // Annotation changes that can be undone / redone.
  canUndo?: boolean;
  canRedo?: boolean;
  // The tab is in edit mode (a click in the margin around the editor still
  // counts as the page).
  editMode?: boolean;
  // Where the click (or the selection) is in the file, as tools write it:
  // `C:\docs.md:4-6` (lib/source-lines.ts formatSpot). Absent off the
  // page's text and while editing.
  spot?: string;
}

export interface MenuActions {
  cut: () => void;
  copy: () => void;
  paste: () => void;
  selectAll: () => void;
  highlight: () => void;
  addNote: () => void;
  copyLink: (href: string) => void;
  goToSection: (href: string) => void;
  toggleEdit: () => void;
  enterReader: () => void;
  leaveReader: () => void;
  showInFolder: (path: string) => void;
  copyPath: (path: string) => void;
  undo: () => void;
  redo: () => void;
  copySpot: (spot: string) => void;
  goTo: () => void;
  // Copies the passage, its place and its notes as a prompt for an assistant.
  copyForAi: () => void;
}

// What a click on `target` is about.
export function classify(target: Element | null, opts: { articleSelector?: string; pageSelector?: string } = {}): { kind: ClickKind; el: Element | null; href?: string } {
  const article = opts.articleSelector ?? '.viewer';
  const pageSel = opts.pageSelector ?? '.scroll';
  if (!target) return { kind: 'chrome', el: null };
  const field = target.closest('textarea, input:not([type]), input[type="text"], input[type="search"], input[type="url"], input[type="email"], input[type="number"]');
  if (field) return { kind: 'field', el: field };
  const editor = target.closest('[contenteditable="true"], [contenteditable=""]');
  if (editor) return { kind: 'editor', el: editor };
  // Controls inside the page (diagram buttons, a note pin) are chrome.
  if (target.closest('button, [role="button"], [role="menu"], [role="dialog"], .note-pin')) return { kind: 'chrome', el: null };
  const link = target.closest(`${article} a[href]`);
  if (link) return { kind: 'link', el: link, href: link.getAttribute('href') ?? '' };
  const page = target.closest(pageSel);
  if (page) return { kind: 'page', el: page };
  return { kind: 'chrome', el: null };
}

// The selection to put back before the menu acts, copied as it was when
// the menu opened: selected text within `within`, and in the editor the
// bare caret as well. Opening the menu moves focus to it, and WebKit then
// drops the editor's caret, so Paste would land at the top of the
// document.
export function selectionToKeep(kind: ClickKind, sel: Selection | null, within: Node | null | undefined): Range | null {
  if (!sel || sel.rangeCount === 0 || !within?.contains(sel.anchorNode)) return null;
  if (sel.isCollapsed && kind !== 'editor') return null;
  return sel.getRangeAt(0).cloneRange();
}

const sep = 'separator' as const;

// The menu for a click, or null for none.
export function menuFor(ctx: ClickContext, a: MenuActions): ContextMenuEntry[] | null {
  const textEditing = (editable: boolean): ContextMenuEntry[] => [
    { label: 'Cut', hint: formatShortcut('Ctrl+X'), disabled: !editable || !ctx.hasSelection, onSelect: a.cut },
    { label: 'Copy', hint: formatShortcut('Ctrl+C'), disabled: !ctx.hasSelection, onSelect: a.copy },
    { label: 'Paste', hint: formatShortcut('Ctrl+V'), disabled: !editable, onSelect: a.paste },
    sep,
    { label: 'Select all', hint: formatShortcut('Ctrl+A'), onSelect: a.selectAll },
  ];

  if (ctx.kind === 'field') return textEditing(!ctx.readOnly);
  if (ctx.kind === 'chrome') return null;

  const spot = ctx.spot;
  const copySpot: ContextMenuEntry[] = spot ? [{ label: 'Copy link to this spot', onSelect: () => a.copySpot(spot) }] : [];

  if (ctx.readerMode) {
    const items: ContextMenuEntry[] = [];
    if (ctx.hasSelection) items.push({ label: 'Copy', hint: formatShortcut('Ctrl+C'), onSelect: a.copy });
    if (ctx.path) items.push({ label: 'Copy for AI', onSelect: a.copyForAi });
    items.push(...copySpot);
    if (items.length) items.push(sep);
    items.push({ label: 'Leave reader mode', hint: 'Esc', onSelect: a.leaveReader });
    return items;
  }

  if (ctx.kind === 'editor') {
    return [...textEditing(true), sep, { label: 'Done editing', hint: formatShortcut('Ctrl+E'), onSelect: a.toggleEdit }];
  }

  if (ctx.kind === 'link' && ctx.href) {
    const href = ctx.href;
    const items: ContextMenuEntry[] = href.startsWith('#')
      ? [{ label: 'Go to section', onSelect: () => a.goToSection(href) }]
      : [{ label: 'Copy link address', onSelect: () => a.copyLink(href) }];
    if (ctx.hasSelection) items.push(sep, { label: 'Copy', hint: formatShortcut('Ctrl+C'), onSelect: a.copy });
    return items;
  }

  // The page.
  if (ctx.hasSelection) {
    return [
      { label: 'Copy', hint: formatShortcut('Ctrl+C'), onSelect: a.copy },
      { label: 'Copy for AI', onSelect: a.copyForAi },
      ...copySpot,
      sep,
      { label: 'Highlight', onSelect: a.highlight },
      { label: 'Add a re.mark', onSelect: a.addNote },
      sep,
      { label: 'Select all', hint: formatShortcut('Ctrl+A'), onSelect: a.selectAll },
    ];
  }
  const items: ContextMenuEntry[] = [];
  if (ctx.canUndo) items.push({ label: 'Undo', hint: formatShortcut('Ctrl+Z'), onSelect: a.undo });
  if (ctx.canRedo) items.push({ label: 'Redo', hint: redoShortcut(), onSelect: a.redo });
  if (items.length) items.push(sep);
  items.push(
    { label: 'Edit', hint: formatShortcut('Ctrl+E'), onSelect: a.toggleEdit },
    { label: 'Reader mode', onSelect: a.enterReader },
  );
  if (ctx.path) {
    const path = ctx.path;
    // Not while editing: the editor isn't the page the lines are counted on.
    if (!ctx.editMode) items.push({ label: 'Go to…', hint: formatShortcut('Ctrl+G'), onSelect: a.goTo });
    if (!ctx.editMode) items.push({ label: 'Copy for AI', onSelect: a.copyForAi });
    items.push(
      sep,
      { label: 'Show in folder', onSelect: () => a.showInFolder(path) },
      { label: 'Copy file path', onSelect: () => a.copyPath(path) },
      ...copySpot,
    );
  }
  items.push(sep, { label: 'Select all', hint: formatShortcut('Ctrl+A'), onSelect: a.selectAll });
  return items;
}
