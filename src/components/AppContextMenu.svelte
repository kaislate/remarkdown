<script lang="ts">
  // The app's right-click menu for everything that doesn't have one of its
  // own (lib/app-context-menu.ts decides what's in it). Runs last — the
  // menus for a highlight, a drawing, a tab or a recent file get the click
  // first and claim it — and always stops the browser's own menu.
  import { get } from 'svelte/store';
  import ContextMenu, { type ContextMenuEntry } from './ContextMenu.svelte';
  import { classify, menuFor, selectionToKeep, type MenuActions } from '../lib/app-context-menu';
  import { readerMode, exitReaderMode, toggleReaderMode } from '../stores/reader-mode';
  import { toggleEditMode } from '../stores/edit-mode';
  import { doc } from '../stores/doc';
  import { currentViewerRoot, resolvedAnnots } from '../stores/annots';
  import { highlightSelection } from '../lib/highlight-selection';
  import { addNoteForSelection } from '../lib/note-actions';
  import { showInFolder, copyPath } from '../lib/file-actions';
  import { goToFragment } from '../lib/place';
  import { linesOf, linesOfRange, formatSpot, type Lines } from '../lib/source-lines';
  import { buildAiPrompt, type AiNote } from '../lib/ai-prompt';
  import { editMode } from '../stores/edit-mode';
  import { goToOpen } from '../stores/go-to';
  import { addToast } from '../stores/toasts';
  import { undoAnnot, redoAnnot, canUndoAnnot, canRedoAnnot } from '../stores/annots';
  import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';

  let menu = $state<{ x: number; y: number; items: ContextMenuEntry[] } | null>(null);

  // What the menu acts on: the field or editor clicked, and the selection
  // as it was (opening the menu takes focus away).
  let target: HTMLElement | null = null;
  // The element actually clicked (inside the page), for "what is under here".
  let clickedEl: Element | null = null;
  let fieldSelection: [number, number] | null = null;
  let savedRange: Range | null = null;

  type Field = HTMLInputElement | HTMLTextAreaElement;
  const isField = (el: Element | null): el is Field => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

  function fieldRange(el: Field): [number, number] | null {
    try {
      return el.selectionStart === null || el.selectionEnd === null ? null : [el.selectionStart, el.selectionEnd];
    } catch {
      return null; // inputs without a text selection (number…)
    }
  }

  // Back to where things were before the menu opened.
  function restore(): void {
    if (isField(target)) {
      target.focus();
      if (fieldSelection) target.setSelectionRange(fieldSelection[0], fieldSelection[1]);
      return;
    }
    target?.focus?.();
    // Not if what it was in has gone (the editor redrew that paragraph).
    if (savedRange?.startContainer.isConnected && savedRange.endContainer.isConnected) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(savedRange);
    }
  }

  // The passage the menu was opened on: the selected words (or nothing), the
  // lines they cover, and the block's text around them.
  function passage(article: HTMLElement): { selected: string; lines: Lines | null; context: string } {
    // The saved range may have been re-rendered away since the menu opened;
    // and the live selection only counts when it is inside the article (one
    // in a field or panel would be quoted as if it were the passage).
    const range = savedRange && article.contains(savedRange.startContainer) ? savedRange : null;
    const live = window.getSelection();
    const liveInside = live && live.rangeCount > 0 && article.contains(live.getRangeAt(0).startContainer)
      ? live.toString()
      : '';
    const selected = range ? range.toString() : liveInside;
    const lines = range && !range.collapsed
      ? linesOfRange(range, article)
      : linesOf(clickedEl ?? range?.startContainer ?? null, article);
    const node: Node | null = range?.startContainer ?? clickedEl;
    const el = node instanceof Element ? node : (node?.parentElement ?? null);
    const block = el?.closest('[data-block-id]');
    const context = block && article.contains(block) ? (block.textContent ?? '').replace(/\s+/g, ' ').trim() : '';
    return { selected, lines, context };
  }

  // The annotations already on those lines (all of them when there are no
  // lines to go by), with the notes' own words.
  function notesOn(article: HTMLElement, lines: Lines | null): AiNote[] {
    const out: AiNote[] = [];
    for (const { annotation, range } of get(resolvedAnnots)) {
      if (!range) continue;
      const at = linesOfRange(range, article);
      // Asked about specific lines: one that can't be placed might be
      // anywhere, so it isn't listed as being here.
      if (lines && !at) continue;
      if (lines && at && (at[0] > lines[1] || at[1] < lines[0])) continue;
      const body =
        annotation.type === 'note'
          ? annotation.body
          : annotation.type === 'highlight'
            ? `“${annotation.anchor.text}”`
            : `drawing (${annotation.shape.kind})`;
      out.push({
        kind: annotation.type,
        // A prompt is no place for a whole essay.
        body: body.length > 500 ? `${body.slice(0, 500)}…` : body,
        lines: at,
      });
    }
    return out;
  }

  async function copyText(text: string): Promise<void> {
    try {
      await writeText(text);
    } catch {
      await navigator.clipboard.writeText(text).catch(() => addToast({ kind: 'error', message: "Couldn't copy." }));
    }
  }

  const actions: MenuActions = {
    cut: () => { restore(); document.execCommand('cut'); },
    copy: () => {
      restore();
      // Fields and the editor copy their own way (the editor keeps its
      // formatting); the page copies the selected text.
      if (isField(target) || target?.isContentEditable) document.execCommand('copy');
      else void copyText(window.getSelection()?.toString() ?? '');
    },
    paste: async () => {
      let text = '';
      try {
        text = await readText();
      } catch {
        text = await navigator.clipboard.readText().catch(() => '');
      }
      restore();
      if (text) document.execCommand('insertText', false, text);
    },
    selectAll: () => {
      if (isField(target)) { target.focus(); target.select(); return; }
      if (target?.isContentEditable) { target.focus(); document.execCommand('selectAll'); return; }
      const article = get(currentViewerRoot);
      if (!article) return;
      const range = document.createRange();
      range.selectNodeContents(article);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    },
    highlight: () => { restore(); highlightSelection(); },
    addNote: () => { restore(); addNoteForSelection(); },
    copyLink: (href) => { void copyText(href).then(() => addToast({ kind: 'info', message: 'Link address copied.' })); },
    goToSection: (href) => {
      const root = get(currentViewerRoot);
      let id: string;
      try {
        id = decodeURIComponent(href.slice(1));
      } catch {
        return;
      }
      if (root) goToFragment(root, id);
    },
    toggleEdit: () => toggleEditMode(),
    enterReader: () => toggleReaderMode(),
    leaveReader: () => exitReaderMode(),
    showInFolder: (path) => void showInFolder(path),
    copyPath: (path) => void copyPath(path),
    undo: () => {
      const what = undoAnnot();
      if (what) addToast({ kind: 'info', message: `Undone: ${what}.` });
    },
    redo: () => {
      const what = redoAnnot();
      if (what) addToast({ kind: 'info', message: `Redone: ${what}.` });
    },
    copySpot: (spot) => { void copyText(spot).then(() => addToast({ kind: 'info', message: `Copied ${spot}` })); },
    goTo: () => goToOpen.set(true),
    copyForAi: () => {
      const article = get(currentViewerRoot);
      const d = get(doc);
      if (!article || !d) return;
      const { selected, lines, context } = passage(article);
      const prompt = buildAiPrompt({ path: d.path, lines, selected, context, notes: notesOn(article, lines) });
      void copyText(prompt).then(() => addToast({ kind: 'info', message: 'Copied context for an assistant.' }));
    },
  };

  // Where on the page the click (or the selection) is, as `path:4-6`: what
  // "Copy link to this spot" copies. None while editing (the editor's page
  // isn't the one the lines were counted on) or off the article's text.
  function spotFor(kind: string, clicked: Element | null, range: Range | null): string | undefined {
    const path = get(doc)?.path;
    const root = get(currentViewerRoot);
    if (!path || !root || get(editMode) || (kind !== 'page' && kind !== 'link')) return undefined;
    const lines = range && !range.collapsed ? linesOfRange(range, root) : linesOf(clicked, root);
    return lines ? formatSpot(path, lines) : undefined;
  }

  function onContextMenu(e: MouseEvent): void {
    // Another menu (a highlight's, a tab's…) has it.
    if (e.defaultPrevented) return;
    // Never the browser's own menu.
    e.preventDefault();
    const { kind, el, href } = classify(e.target as Element | null);
    clickedEl = e.target instanceof Element ? e.target : null;
    target = el instanceof HTMLElement ? el : null;
    fieldSelection = null;
    savedRange = null;

    let hasSelection = false;
    let readOnly = false;
    if (isField(el)) {
      fieldSelection = fieldRange(el);
      hasSelection = !!fieldSelection && fieldSelection[0] !== fieldSelection[1];
      readOnly = el.readOnly || el.disabled;
    } else {
      const within = kind === 'editor' ? el : get(currentViewerRoot);
      savedRange = selectionToKeep(kind, window.getSelection(), within);
      hasSelection = !!savedRange && !savedRange.collapsed;
    }

    const spot = spotFor(kind, e.target as Element | null, savedRange);
    const items = menuFor(
      { kind, readerMode: get(readerMode), hasSelection, readOnly, href, path: get(doc)?.path, canUndo: canUndoAnnot(), canRedo: canRedoAnnot(), spot, editMode: get(editMode) },
      actions,
    );
    menu = items ? { x: e.clientX, y: e.clientY, items } : null;
  }
</script>

<svelte:window oncontextmenu={onContextMenu} />

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} label="Options" items={menu.items} onclose={() => (menu = null)} />
{/if}
