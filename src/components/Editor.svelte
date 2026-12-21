<!-- src/components/Editor.svelte -->
<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { get } from 'svelte/store';
  import type { EditorView } from 'prosemirror-view';
  import { toggleMark } from 'prosemirror-commands';
  import { TextSelection } from 'prosemirror-state';
  import { createEditorView, insertCallout, insertCodeBlock, insertTaskList, insertTable, insertMermaid, insertSequenceDiagram, insertDiagram } from '../lib/editor/view';
  import type { StarterKind } from '../lib/editor/mermaid-commands';
  import { insertFootnote } from '../lib/editor/footnote-commands';
  import { currentBlockStyle, setBlockStyle, insertDivider, insertFormula, insertImage, type BlockStyle } from '../lib/editor/block-commands';
  import { openImageDialog, savePastedImage, toAssetUrl } from '../lib/tauri-api';
  import { imageSrcFor, resolveImageSrc } from '../lib/image-paths';
  import { addToast } from '../stores/toasts';
  import { editorSchema } from '../lib/editor/schema';
  import EditorToolbar from './EditorToolbar.svelte';
  import { serializeDocToMarkdown } from '../lib/editor/serializer';
  import { parseMarkdownToDoc } from '../lib/editor/parser';
  import { Slice } from 'prosemirror-model';
  import { editorInsert } from '../stores/editor-insert';
  import EditorBubbleMenu from './EditorBubbleMenu.svelte';
  import TableActionsMenu from './TableActionsMenu.svelte';
  import { tableActionsKey } from '../lib/editor/table-actions-plugin';
  import {
    addRowAfterCmd,
    addColumnAfterCmd,
    deleteRowCmd,
    deleteColumnCmd,
  } from '../lib/editor/table-commands';

  import type { DocSession } from '../stores/sessions';
  import { onBeforeSwitch } from '../stores/tabs';
  import { currentEditorRoot } from '../stores/viewport';
  import { settings } from '../stores/settings';
  import LineNumbers from './LineNumbers.svelte';
  import { createLineColumn, type LineColumn } from '../lib/editor/line-column';
  import { rowMiddle } from '../lib/editor/row-middle';
  import type { ShownLine } from '../lib/line-numbers-layout';

  interface Props {
    initialMarkdown: string;
    // A reader for the new markdown, on every change (see createEditorView).
    onChange: (readMarkdown: () => string) => void;
    // The tab this editor belongs to. When the user switches away we stash
    // the editor state on it, and a later mount resumes from that state
    // (document, selection, undo history) instead of re-parsing markdown.
    session?: DocSession;
    // The file as it is on disk, when the editor opens on exactly that (no
    // unsaved edits carried over): line numbers are its lines until the
    // first change.
    diskMarkdown?: string;
  }
  let { initialMarkdown, onChange, session, diskMarkdown }: Props = $props();

  // Line numbers beside the text (LineNumbers.svelte, line-column.ts).
  let lineColumn: LineColumn | null = null;
  let numberLines = $state<ShownLine[]>([]);
  let editorFocused = $state(false);
  let scroller: HTMLElement | null = null;
  let surfaceResize: ResizeObserver | null = null;
  const lineMode = $derived($settings.editLineNumbers);

  function rowY(pos: number): number | null {
    const v = view;
    if (!v || !parentEl) return null;
    try {
      return rowMiddle(v, pos) - parentEl.getBoundingClientRect().top;
    } catch {
      return null;
    }
  }

  function visibleBand() {
    const top = parentEl?.getBoundingClientRect().top ?? 0;
    const r = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    return { top: r.top - top, bottom: r.bottom - top };
  }

  const refreshNumbers = () => lineColumn?.refresh();

  function startLineNumbers() {
    if (!view || lineColumn) return;
    lineColumn = createLineColumn({
      view,
      diskText: diskMarkdown ?? null,
      mode: () => (get(settings).editLineNumbers === 'always' ? 'always' : 'cursor'),
      rowY,
      band: visibleBand,
      onLines: (l) => { numberLines = l; },
    });
    lineColumn.refresh();
  }

  function stopLineNumbers() {
    lineColumn?.destroy();
    lineColumn = null;
    numberLines = [];
  }

  // On, off, or switched between around-the-cursor and always.
  $effect(() => {
    const mode = lineMode;
    if (!view) return;
    if (mode === 'off') stopLineNumbers();
    else {
      startLineNumbers();
      lineColumn?.refresh();
    }
  });

  let parentEl = $state<HTMLDivElement | null>(null);
  let view: EditorView | null = null;
  let unsubInsert: (() => void) | null = null;

  // Bubble-menu state — recomputed on every selection change. linkHref
  // is the href of any link mark active across the whole selection;
  // empty string when there's no link or the link only covers part of
  // the range. Pre-fills the link popover when the user opens it.
  let bubble = $state({
    visible: false,
    x: 0,
    y: 0,
    marks: new Set<string>(),
    linkHref: '',
  });

  // Table actions menu state — recomputed on selection / doc change
  // alongside `bubble`. Visible when the cursor is inside any table
  // (the table-actions plugin tracks the active table's pos). The
  // menu floats above the active table's top edge.
  let tableMenu = $state({ visible: false, x: 0, y: 0 });

  // The style of the block the cursor is in, for the toolbar's Text style.
  let blockStyle = $state<BlockStyle | null>('paragraph');
  function updateBlockStyle() {
    if (view) blockStyle = currentBlockStyle(view.state);
  }

  function onBlockStyle(style: BlockStyle) {
    const v = view;
    if (!v) return;
    v.focus();
    setBlockStyle(style)(v.state, v.dispatch, v);
    updateBlockStyle();
  }

  const docDir = () => (session ? get(session.doc)?.dir : undefined);

  // A picture from disk, linked relative to the document's folder.
  async function pickImage(v: EditorView) {
    const dir = docDir();
    let picked: string | null = null;
    try {
      picked = await openImageDialog(dir);
    } catch {
      addToast({ kind: 'error', message: "Couldn't open the picture chooser." });
      return;
    }
    if (!picked) return;
    const name = picked.split(/[\\/]/).pop() ?? '';
    const alt = name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
    v.focus();
    insertImage(dir ? imageSrcFor(dir, picked) : picked, alt)(v.state, v.dispatch);
  }

  // Bytes over the IPC as text (base64): a picture is not JSON-friendly.
  function toBase64(bytes: Uint8Array): string {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  // A picture pasted into the editor (a screenshot, one copied from a
  // browser or a file manager): written beside the document and linked
  // relative to it, as the Image button does with one picked from disk.
  async function pasteImage(v: EditorView, file: File) {
    const d = session ? get(session.doc) : null;
    const dir = docDir();
    if (!d || !dir) {
      addToast({ kind: 'warning', message: 'Save the document before pasting a picture into it.' });
      return;
    }
    const ext = (file.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg');
    const name = /\.[a-z0-9]+$/i.test(file.name) ? file.name : `pasted-image.${ext}`;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = await savePastedImage(d.path, name, toBase64(bytes));
      v.focus();
      const alt = name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
      insertImage(imageSrcFor(dir, saved), alt)(v.state, v.dispatch);
    } catch (e) {
      addToast({ kind: 'error', message: `Couldn't add the picture: ${String(e)}` });
    }
  }

  // Only an image from the clipboard is taken over; text pastes as usual.
  function onPaste(e: ClipboardEvent) {
    const v = view;
    if (!v) return;
    for (const item of e.clipboardData?.items ?? []) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (!file) continue;
      e.preventDefault();
      e.stopPropagation();
      void pasteImage(v, file);
      return;
    }
  }

  function updateBubble() {
    const v = view;
    if (!v) return;
    const sel = v.state.selection;
    if (sel.empty) {
      bubble = { ...bubble, visible: false };
      return;
    }
    // PM's coordsAtPos returns viewport-relative coordinates. The bubble
    // menu is absolutely positioned inside .editor-shell (position:relative),
    // so we have to subtract the shell's bounding rect to get the right
    // coordinates relative to its containing block.
    const shellEl = parentEl?.closest<HTMLElement>('.editor-shell');
    const shellRect = shellEl?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const fromCoords = v.coordsAtPos(sel.from);
    const toCoords = v.coordsAtPos(sel.to);
    const x = (fromCoords.left + toCoords.right) / 2 - shellRect.left;
    const y = Math.min(fromCoords.top, toCoords.top) - shellRect.top;
    // Active marks: prefer marksAcross (which returns marks active over
    // the FULL selection range, not just at the start). storedMarks
    // takes precedence for cursor-position-toggle cases.
    const marks = new Set<string>();
    const stored = v.state.storedMarks ?? sel.$from.marksAcross(sel.$to) ?? [];
    for (const m of stored) marks.add(m.type.name);
    const linkMark = stored.find((m) => m.type.name === 'link');
    const linkHref = linkMark ? String(linkMark.attrs.href ?? '') : '';
    bubble = { visible: true, x, y, marks, linkHref };
  }

  function updateTableMenu() {
    const v = view;
    if (!v) {
      tableMenu = { ...tableMenu, visible: false };
      return;
    }
    const ps = tableActionsKey.getState(v.state);
    if (!ps?.active) {
      tableMenu = { ...tableMenu, visible: false };
      return;
    }
    const tableNode = v.state.doc.nodeAt(ps.active.tablePos);
    if (!tableNode) {
      tableMenu = { ...tableMenu, visible: false };
      return;
    }
    // Use the table's actual DOM bounding rect to center the menu
    // horizontally over the table — view.nodeDOM returns the rendered
    // <table> element; its rect gives us a true center, not the
    // approximation that coordsAtPos(tablePos + 1) yields (which is
    // anchored at the first cell's left edge).
    const tableEl = v.nodeDOM(ps.active.tablePos);
    if (!(tableEl instanceof HTMLElement)) {
      tableMenu = { ...tableMenu, visible: false };
      return;
    }
    const tableRect = tableEl.getBoundingClientRect();
    const shellEl = parentEl?.closest<HTMLElement>('.editor-shell');
    const shellRect = shellEl?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const x = tableRect.left - shellRect.left + tableRect.width / 2;
    const y = tableRect.top - shellRect.top;
    tableMenu = { visible: true, x, y };
  }

  function runTableCmd(cmd: typeof addRowAfterCmd) {
    const v = view;
    if (!v) return;
    cmd(v.state, v.dispatch);
    v.focus();
    // Re-evaluate menu position after the command runs — row/column
    // mutations change the table's bounding rect.
    void tick().then(updateTableMenu);
  }

  // Belt-and-braces: if PM's selection somehow landed inside a code_block
  // (e.g. the user clicked into the mermaid wrapper before the
  // contentEditable=false fix took effect, or a future regression
  // re-introduces the issue), move it to a safe paragraph position OUTSIDE
  // any code_block. Without this, three of the toolbar inserts
  // (insertCodeBlock, insertTaskList, insertMermaid) refuse to run, and the
  // other two (insertCallout, insertTable) silently wrap the code_block in
  // a callout/table wrapper instead of inserting at top-level — both
  // surprising and undesirable. The fix moves the cursor to the end of the
  // first non-code_block text position so the user gets a predictable
  // insert point regardless of where they clicked.
  function ensureSelectionOutsideCodeBlock(v: EditorView) {
    // Svelte 5 reserves identifiers starting with `$` (rune syntax), so we
    // can't bind PM's `$from` directly — read it as a normal field instead.
    const fromPos = v.state.selection.$from;
    if (fromPos.parent.type.name !== 'code_block') return;
    // Walk descendants for the first non-code text-block position; fall back
    // to position 1 (start of doc) if the doc is somehow all code blocks.
    let safePos = -1;
    v.state.doc.descendants((node, pos) => {
      if (safePos !== -1) return false;
      if (node.isTextblock && node.type.name !== 'code_block') {
        safePos = pos + 1;
        return false;
      }
      return true;
    });
    if (safePos === -1) safePos = 1;
    const tr = v.state.tr.setSelection(
      TextSelection.near(v.state.doc.resolve(safePos)),
    );
    v.dispatch(tr);
  }

  // The Markdown itself, shown over the page on request (read-only: the
  // styled editor is where changes are made).
  let sourceOpen = $state(false);
  let source = $state('');

  async function copySource() {
    try {
      const { writeText } = await import('@tauri-apps/plugin-clipboard-manager');
      await writeText(source);
    } catch {
      await navigator.clipboard?.writeText(source).catch(() => {});
    }
  }

  function onToolbarInsert(action: string, diagram?: StarterKind) {
    if (action === 'source') {
      sourceOpen = !sourceOpen;
      if (sourceOpen && view) source = serializeDocToMarkdown(view.state.doc);
      return;
    }
    const v = view;
    if (!v) return;
    // Focus first so the editor is the active element when the command
    // runs — some browsers won't apply selection updates to an unfocused
    // contentEditable, which would leave dispatchTransaction running
    // against a stale selection.
    v.focus();
    ensureSelectionOutsideCodeBlock(v);
    if (action === 'callout') {
      insertCallout('info')(v.state, v.dispatch);
    } else if (action === 'code') {
      insertCodeBlock('')(v.state, v.dispatch);
    } else if (action === 'tasks') {
      insertTaskList()(v.state, v.dispatch);
    } else if (action === 'table') {
      insertTable(3, 2)(v.state, v.dispatch);
    } else if (action === 'footnote') {
      insertFootnote(v.state, v.dispatch);
    } else if (action === 'mermaid') {
      insertMermaid()(v.state, v.dispatch);
    } else if (action === 'sequence') {
      insertSequenceDiagram()(v.state, v.dispatch);
    } else if (action === 'diagram' && diagram) {
      insertDiagram(diagram)(v.state, v.dispatch);
    } else if (action === 'divider') {
      insertDivider(v.state, v.dispatch);
    } else if (action === 'formula') {
      // Open the new formula's editor straight away.
      insertFormula((pos) => void tick().then(() => (v.nodeDOM(pos) as HTMLElement | null)?.click()))(v.state, v.dispatch);
      return;
    } else if (action === 'image') {
      void pickImage(v);
      return;
    }
    v.focus();
    updateBlockStyle();
  }

  function onBubbleMark(name: 'strong' | 'em' | 'strike' | 'code' | 'sub' | 'sup') {
    const v = view;
    if (!v) return;
    const markType = editorSchema.marks[name];
    if (!markType) return;
    toggleMark(markType)(v.state, v.dispatch);
    v.focus();
    void tick().then(updateBubble);
  }

  // Apply (or clear) the link mark from the popover. Empty url means
  // "remove any link mark in the selection". We always remove first so
  // a single Apply also overwrites an existing href instead of layering
  // a second mark on top.
  function onApplyLink(url: string) {
    const v = view;
    if (!v) return;
    const linkType = editorSchema.marks.link;
    if (!linkType) return;
    const sel = v.state.selection;
    if (sel.empty) return;
    let tr = v.state.tr.removeMark(sel.from, sel.to, linkType);
    if (url) {
      tr = tr.addMark(sel.from, sel.to, linkType.create({ href: url }));
    }
    v.dispatch(tr);
    v.focus();
    void tick().then(updateBubble);
  }

  // Hide the bubble on ANY mousedown that isn't on the toolbar or
  // bubble menu itself. mouseup will re-show it if the selection is
  // still non-empty (i.e., the user finished a new drag-select). This
  // handles three cases that the previous "click outside parentEl"
  // check missed:
  //   - Click inside the editor on a different point (PM may keep
  //     its selection if the click lands inside the existing range
  //     or hits a non-text element).
  //   - Click on chrome / blank canvas / minimap area.
  //   - Click during a text selection that PM doesn't fully collapse.
  // We allow the toolbar and bubble menu through so their buttons
  // can fire (combined with onmousedown preventDefault on each
  // button so the editor's selection survives the click).
  function onAnyMouseDown(e: MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('.editor-toolbar')) return;
    if (target.closest('.editor-bubble-menu')) return;
    // Allow clicks inside the table-actions menu to fall through to
    // its button handlers without dismissing the bubble — the table
    // menu is its own visibility lifecycle (driven by selection-in-
    // table state) so we don't need to hide it here.
    if (target.closest('.table-actions-menu')) return;
    bubble = { ...bubble, visible: false };
  }

  // Wrappers fire BOTH bubble + table-menu updates on every event —
  // selections and doc changes can affect either. Cheap to run both
  // since each early-returns when its precondition isn't met.
  // After PM has read the new selection from the DOM.
  function onSelectionChange() {
    requestAnimationFrame(updateBlockStyle);
  }

  function onSelectionMaybeChanged() {
    updateBubble();
    updateTableMenu();
    updateBlockStyle();
  }

  onMount(() => {
    if (!parentEl) return;
    view = createEditorView(parentEl, initialMarkdown, (read) => {
      // The source view follows the document while it is open (one
      // serialization per change, only then).
      if (sourceOpen) source = read();
      onChange(read);
      updateBubble();
      updateTableMenu();
      updateBlockStyle();
    }, session?.editorState ?? undefined, (src) => resolveImageSrc(src, docDir(), toAssetUrl), (tr) => lineColumn?.transaction(tr));
    editorFocused = view.hasFocus();
    view.dom.addEventListener('focusin', onEditorFocus);
    view.dom.addEventListener('focusout', onEditorFocus);
    scroller = parentEl.closest<HTMLElement>('.scroll');
    scroller?.addEventListener('scroll', refreshNumbers, { passive: true });
    window.addEventListener('resize', refreshNumbers);
    if (typeof ResizeObserver === 'function') {
      surfaceResize = new ResizeObserver(refreshNumbers);
      surfaceResize.observe(parentEl);
    }
    if (get(settings).editLineNumbers !== 'off') startLineNumbers();
    updateBlockStyle();
    currentEditorRoot.set(view.dom);
    // A template from the command palette: parsed as Markdown and put in at
    // the cursor (plain text if it can't be parsed).
    unsubInsert = editorInsert.subscribe((pending) => {
      const v = view;
      if (!pending || !v || !session || pending.session !== session.id) return;
      editorInsert.set(null);
      // An empty template would delete the selection.
      if (!pending.text.trim()) return;
      try {
        v.dispatch(v.state.tr.replaceSelection(new Slice(parseMarkdownToDoc(pending.text).content, 0, 0)).scrollIntoView());
      } catch {
        try {
          v.dispatch(v.state.tr.insertText(pending.text, v.state.selection.from));
        } catch {
          // The editor changed under it: nothing to do.
        }
      }
      v.focus();
    });
    parentEl.addEventListener('mouseup', onSelectionMaybeChanged);
    parentEl.addEventListener('keyup', onSelectionMaybeChanged);
    parentEl.addEventListener('paste', onPaste);
    document.addEventListener('mousedown', onAnyMouseDown);
    // The Text style follows the cursor however it moves (only the
    // toolbar label, so no race with the bubble — see below).
    document.addEventListener('selectionchange', onSelectionChange);
    // NOTE: previously had a `selectionchange` listener too, but it
    // races onAnyMouseDown — every click outside the editor changes
    // the document selection, fires selectionchange, which calls
    // updateBubble, which reads PM's still-non-empty state and
    // re-shows the bubble we just hid. mouseup + keyup on parentEl
    // catch the cases that matter (drag-select, shift+arrow), and
    // onAnyMouseDown handles dismissal.
  });

  const offBeforeSwitch = onBeforeSwitch((outgoing) => {
    if (session && outgoing === session && view) session.editorState = view.state;
  });

  onDestroy(() => {
    offBeforeSwitch();
    unsubInsert?.();
    // A template waiting for this tab goes with it (nothing else would take it).
    editorInsert.update((pending) => (pending && session && pending.session === session.id ? null : pending));
    if (parentEl) {
      parentEl.removeEventListener('mouseup', onSelectionMaybeChanged);
      parentEl.removeEventListener('keyup', onSelectionMaybeChanged);
      parentEl.removeEventListener('paste', onPaste);
    }
    document.removeEventListener('mousedown', onAnyMouseDown);
    document.removeEventListener('selectionchange', onSelectionChange);
    // Only clear it if it's still ours (a remount may have set the next one).
    if (view && get(currentEditorRoot) === view.dom) currentEditorRoot.set(null);
    stopLineNumbers();
    scroller?.removeEventListener('scroll', refreshNumbers);
    window.removeEventListener('resize', refreshNumbers);
    surfaceResize?.disconnect();
    view?.dom.removeEventListener('focusin', onEditorFocus);
    view?.dom.removeEventListener('focusout', onEditorFocus);
    view?.destroy();
    view = null;
  });

  // Focus can move while a component is still rendering (a diagram's
  // popover focusing its field), when Svelte forbids changing state: note
  // it just after instead.
  function onEditorFocus(e: FocusEvent) {
    const focused = e.type === 'focusin';
    queueMicrotask(() => { editorFocused = focused; });
  }
</script>

<div class="editor-shell">
  <EditorToolbar onInsert={onToolbarInsert} {blockStyle} {onBlockStyle} />
  <div class="editor-surface" bind:this={parentEl}>
    {#if lineMode !== 'off'}
      <LineNumbers
        lines={numberLines}
        side={$settings.lineNumbersSide}
        dimmed={lineMode === 'cursor' && !editorFocused}
      />
    {/if}
  </div>
  {#if sourceOpen}
    <div class="source-panel" role="region" aria-label="Markdown source">
      <header>
        <span>Markdown</span>
        <span class="spacer"></span>
        <button onclick={copySource}>Copy</button>
        <button aria-label="Close the Markdown view" onclick={() => (sourceOpen = false)}>&#x00D7;</button>
      </header>
      <pre>{source}</pre>
    </div>
  {/if}
  <EditorBubbleMenu
    visible={bubble.visible}
    x={bubble.x}
    y={bubble.y}
    onMark={onBubbleMark}
    onApplyLink={onApplyLink}
    activeMarks={bubble.marks}
    linkHref={bubble.linkHref}
  />
  <TableActionsMenu
    visible={tableMenu.visible}
    x={tableMenu.x}
    y={tableMenu.y}
    onAddRow={() => runTableCmd(addRowAfterCmd)}
    onAddCol={() => runTableCmd(addColumnAfterCmd)}
    onDelRow={() => runTableCmd(deleteRowCmd)}
    onDelCol={() => runTableCmd(deleteColumnCmd)}
  />
</div>

<style>
  .editor-shell {
    width: 100%;
    position: relative;
  }
  /* The Markdown itself, over the page: read-only, scrollable, copyable. */
  .source-panel {
    position: fixed;
    top: 96px;
    right: 24px;
    bottom: 96px;
    width: min(560px, 46vw);
    z-index: 125;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--glass-border);
    border-radius: 12px;
    background: var(--bg-1);
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.4);
    overflow: hidden;
  }
  .source-panel header {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--glass-border);
    font-family: var(--font-sans);
    font-size: 12px;
    color: var(--fg-1);
  }
  .source-panel .spacer { flex: 1 1 auto; }
  .source-panel button {
    border: 1px solid var(--glass-border);
    border-radius: 5px;
    background: transparent;
    color: var(--fg-1);
    font-family: inherit;
    font-size: 11px;
    padding: 2px 8px;
    cursor: pointer;
  }
  .source-panel button:hover { background: var(--glass-fill); color: var(--fg-0); }
  .source-panel pre {
    flex: 1 1 auto;
    margin: 0;
    padding: 12px 14px;
    overflow: auto;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--fg-0);
  }
  .editor-surface {
    width: 100%;
    /* Match the read-mode `.viewer` structure exactly: padding lives on
       the OUTER container, not on the contenteditable inside. The
       read-mode rule is `padding: 96px 48px 160px` on the article;
       here we shave 36px off the top to compensate for the toolbar
       sitting above. Left/right (48px) and bottom (160px) match the
       reader so a paragraph wraps at the same column in both modes.
       (Previously the padding lived on the inner `.ProseMirror`, which
       interacted oddly with PM's auto-width tracking and produced a
       visibly narrower column in edit mode.) */
    padding: 60px 48px 160px;
    box-sizing: content-box;
  }
  :global(.editor-surface .ProseMirror) {
    outline: none;
    min-height: 60vh;
  }
</style>
