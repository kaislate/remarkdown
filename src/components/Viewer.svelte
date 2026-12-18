<script lang="ts">
  import { doc } from '../stores/doc';
  import { currentViewerRoot, annots, updateAnnotation } from '../stores/annots';
  import { viewerScroll } from '../stores/viewport';
  import { recordProgress } from '../stores/reading-progress';
  import HighlightLayer from './HighlightLayer.svelte';
  import NoteLayer from './NoteLayer.svelte';
  import DrawLayer from './DrawLayer.svelte';
  import MermaidRenderer from './MermaidRenderer.svelte';
  import MarginaliaColumn from './MarginaliaColumn.svelte';
  import SourceLineHint from './SourceLineHint.svelte';
  import ReaderLineNumbers from './ReaderLineNumbers.svelte';
  import { readerMode } from '../stores/reader-mode';
  import { reattachTarget, cancelReattach } from '../stores/reattach';
  import { createAnchor, rangeTouchesDiagram, DIAGRAM_ANNOTATION_HINT } from '../lib/anchoring';
  import { addToast } from '../stores/toasts';
  import { get } from 'svelte/store';
  import type { Drawing } from '../lib/schema';
  import { editMode } from '../stores/edit-mode';
  import { pauseFileWatcher, resumeFileWatcher, loadIntoSession } from '../stores/doc';
  import { editorComponent, loadEditor } from '../lib/editor-loader';
  import { saveEditedMarkdown, savesSettled } from '../lib/edit-save';
  import { debounce } from '../lib/editor/debounce';
  import type { Debounced } from '../lib/editor/debounce';
  import { settings } from '../stores/settings';
  import { activeSession, type DocSession } from '../stores/sessions';
  import { onBeforeSwitch, restoreScroll, samePath } from '../stores/tabs';
  import { onDestroy } from 'svelte';
  import { fade } from 'svelte/transition';
  import { installSmoothScroll, GLIDE_SCALES } from '../lib/smooth-scroll';
  import { platform } from '../lib/platform';
  import { activeModal } from '../stores/modals';
  import { linkAction } from '../lib/link-action';
  import { openPaths, openViaDialog } from '../lib/open-files';
  import { newDocument } from '../lib/doc-actions';
  import { openExternal, readDocument, toAssetUrl } from '../lib/tauri-api';
  import { render } from '../lib/MarkdownRenderer';
  import { joinPath, resolveImageSrc } from '../lib/image-paths';
  import { applyPendingPlace, goToFragment, placeRequests } from '../lib/place';
  import { allowRemoteImages, remoteAllowed } from '../stores/remote-images';
  import { resolveVaultAlias } from '../stores/vault';

  // No cross-fade under reduced motion, nor on the E-ink reader theme
  // (no animation at all there).
  function reducedMotion(): boolean {
    if (get(readerMode) && get(settings).readerTheme === 'eink') return true;
    return typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  }

  let articleEl = $state<HTMLElement | null>(null);
  let scrollEl = $state<HTMLElement | null>(null);

  // Pictures from the web the renderer left unloaded (MarkdownRenderer):
  // loaded once this document's "Show" - or the setting, which then blocks
  // none - says so. Counted so the page can offer the choice.
  let remoteBlocked = $state(0);
  $effect(() => {
    const article = articleEl;
    const d = $doc;
    const allowed = d ? $remoteAllowed.has(d.path) : false;
    if (!article) {
      remoteBlocked = 0;
      return;
    }
    let blocked = 0;
    for (const img of article.querySelectorAll<HTMLImageElement>('img[data-remote-src]')) {
      // An embedded note's pictures are its own: showing this document's
      // doesn't load them (that would be consent for another document).
      if (img.closest('.note-embed')) continue;
      if (allowed) {
        if (!img.getAttribute('src')) img.src = img.dataset.remoteSrc ?? '';
      } else if (!img.getAttribute('src')) {
        blocked += 1;
      }
    }
    remoteBlocked = blocked;
  });

  // The editor's code arrives separately (lib/editor-loader.ts); edit mode
  // fetches it now if the background prefetch hasn't yet.
  $effect(() => {
    if ($editMode) void loadEditor().catch((err) => console.error('[remarkdown] could not load the editor:', err));
  });

  // Edge-style smooth scrolling for the wheel and keys. Checked per event,
  // so turning it off (or reduced motion / e-ink) applies at once; nothing
  // is taken over while a dialog is up. WebKit (macOS, Linux) has its
  // notches counted rather than measured, so each still goes 1/8 page.
  $effect(() => {
    const el = scrollEl;
    if (!el) return;
    return installSmoothScroll(el, {
      enabled: () => get(settings).smoothScrolling && !reducedMotion() && get(activeModal) === null,
      glide: () => GLIDE_SCALES[get(settings).smoothScrollGlide],
      wheelByNotch: platform() !== 'windows',
    });
  });

  $effect(() => {
    if (articleEl) currentViewerRoot.set(articleEl);
    return () => currentViewerRoot.set(null);
  });

  $effect(() => {
    if (scrollEl) viewerScroll.set(scrollEl);
    return () => viewerScroll.set(null);
  });

  // Track reading progress while a doc is open. A scroll fires many events
  // per frame (and each write walks the whole progress map), so only the
  // latest position is recorded, once per animation frame.
  $effect(() => {
    const el = scrollEl;
    const currentDoc = $doc;
    if (!el || !currentDoc) return;
    let frame: number | null = null;
    let latest = 0;
    const onScroll = () => {
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 0) return; // no scrollable content yet
      latest = el.scrollTop / max;
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        recordProgress(currentDoc.path, latest);
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  });

  // Embeds (![[…]], markdown-it-wiki.ts): a picture is shown, another note's
  // content is read and rendered in place. One level only (an embed inside
  // an embed is dropped), and the embedded html keeps none of its ids or
  // block ids - it is not part of this document and must not answer for it.
  const PICTURE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
  const NOTE = /\.(md|markdown|mkd|mdown|mkdn|mdwn)$/i;
  // More than this in one document is not a document any more.
  const MAX_EMBEDS = 20;
  // One read and one render per note, however many places embed it; kept
  // for the document that is shown, cleared when another is.
  const embedCache = new Map<string, Promise<{ html: string; big: boolean }>>();
  let embedCacheFor = '';

  function embedHtml(path: string): Promise<{ html: string; big: boolean }> {
    let load = embedCache.get(path);
    if (!load) {
      load = readDocument(path)
        .then(async (r) => {
          // Too long to show inside another note: a way there instead.
          if (r.bytes > 1024 * 1024) return { html: '', big: true };
          const inner = await render(r.markdown, { baseDir: r.dir, toAssetUrl, blockRemoteImages: true });
          const holder = document.createElement('div');
          holder.innerHTML = inner.html;
          // Not part of this document: no ids or block ids of its own (they
          // would answer for it), no embeds inside embeds (a cycle ends), and
          // no diagrams (they are drawn late, by id, over the whole page).
          for (const n of holder.querySelectorAll('[id]')) n.removeAttribute('id');
          for (const n of holder.querySelectorAll('[data-block-id], [data-src]')) {
            n.removeAttribute('data-block-id');
            n.removeAttribute('data-src');
          }
          for (const n of holder.querySelectorAll('[data-embed]')) n.remove();
          for (const n of holder.querySelectorAll('.mermaid-block')) {
            const pre = document.createElement('pre');
            pre.textContent = n.getAttribute('data-mermaid') ?? '';
            n.replaceWith(pre);
          }
          return { html: holder.innerHTML, big: false };
        });
      // A failure isn't kept: asking again may work.
      load.catch(() => embedCache.delete(path));
      embedCache.set(path, load);
    }
    return load;
  }

  async function fillEmbed(el: HTMLElement, target: string, dir: string, ownPath: string, budget: { left: number }): Promise<void> {
    if (PICTURE.test(target)) {
      // The same src policy as any picture in a document.
      const src = resolveImageSrc(target, dir, toAssetUrl);
      if (!src) {
        el.textContent = `(${target} can’t be shown here)`;
        return;
      }
      const img = document.createElement('img');
      img.src = src;
      img.alt = target.split(/[\\/]/).pop() ?? target;
      img.loading = 'lazy';
      img.decoding = 'async';
      el.replaceWith(img);
      return;
    }
    const path = joinPath(dir, NOTE.test(target) ? target : `${target}.md`);
    if (samePath(path, ownPath)) {
      el.textContent = '(this note)';
      return;
    }
    if (budget.left <= 0) {
      el.textContent = '(too many embeds in one document)';
      return;
    }
    budget.left -= 1;
    // Filled once: a later pass (a settings change, a re-render) does not
    // read it again.
    el.removeAttribute('data-embed');
    el.classList.add('note-embed');
    el.setAttribute('data-embed-root', '');
    // Its own links are relative to the note it came from, not to this one.
    el.setAttribute('data-embed-dir', dir);
    try {
      const { html, big } = await embedHtml(path);
      // Another document was shown meanwhile: this node is gone.
      if (!el.isConnected) return;
      if (big) {
        const a = document.createElement('a');
        a.href = NOTE.test(target) ? target : `${target}.md`;
        a.textContent = target;
        el.replaceChildren(a);
        return;
      }
      el.innerHTML = html;
    } catch {
      if (el.isConnected) el.textContent = `(${target} not found)`;
    }
  }

  $effect(() => {
    const article = articleEl;
    const d = $doc;
    if (!article || !d) return;
    if (embedCacheFor !== d.path) {
      embedCache.clear();
      embedCacheFor = d.path;
    }
    const budget = { left: MAX_EMBEDS };
    for (const el of article.querySelectorAll<HTMLElement>('[data-embed]')) {
      const target = el.dataset.embed ?? '';
      if (target) void fillEmbed(el, target, d.dir, d.path, budget);
    }
  });

  // Re-attach mode: while $reattachTarget is set, the next non-empty
  // text selection inside the article commits a new anchor for that
  // annotation. This intentionally listens at the article level
  // regardless of the active tool — re-attach takes precedence over
  // the tool rail (which is also disabled via the body.reattach-mode
  // CSS).
  $effect(() => {
    const target = $reattachTarget;
    if (!target || !articleEl) return;
    const root = articleEl;

    const onMouseUp = () => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (range.collapsed) return; // Empty selection — ignore (user can keep trying or press Esc).

      // Validate the range start + end are inside an article block.
      const startBlock = (range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as Element)
        : range.startContainer.parentElement
      )?.closest('[data-block-id]') as HTMLElement | null;
      const endBlock = (range.endContainer.nodeType === Node.ELEMENT_NODE
        ? (range.endContainer as Element)
        : range.endContainer.parentElement
      )?.closest('[data-block-id]') as HTMLElement | null;
      if (!startBlock || !endBlock) {
        addToast({
          kind: 'warning',
          message: 'Re-attach: select text inside the article. Press Esc to cancel.',
        });
        return;
      }

      // Same rule as creating a highlight/note: diagram text can't hold
      // a text anchor (see rangeTouchesDiagram).
      if (rangeTouchesDiagram(range)) {
        addToast({ kind: 'warning', message: `Re-attach: ${DIAGRAM_ANNOTATION_HINT}` });
        return;
      }

      const newAnchor = createAnchor(range, root);
      if (!newAnchor) {
        addToast({
          kind: 'warning',
          message: 'Re-attach: could not anchor to that selection. Try a different range.',
        });
        return;
      }

      // Find the annotation in the raw store and build the right patch
      // depending on its type.
      const all = get(annots);
      const a = all.find((x) => x.id === target.annotationId);
      if (!a) {
        cancelReattach();
        return;
      }

      const newBlockId = startBlock.getAttribute('data-block-id') ?? '';

      updateAnnotation(target.annotationId, (current) => {
        if (current.type === 'highlight' || current.type === 'note') {
          return { ...current, anchor: newAnchor };
        }
        // Drawings — anchor structure varies by shape kind.
        if (current.type === 'drawing') {
          const d = current as Drawing;
          const kind = d.shape.kind;
          if (kind === 'circle' || kind === 'rectangle' || kind === 'underline' || kind === 'strikethrough') {
            return { ...d, shape: { ...d.shape, anchor: newAnchor } };
          }
          if (kind === 'circle-empty') {
            return {
              ...d,
              shape: { ...d.shape, anchor: { ...d.shape.anchor, blockId: newBlockId } },
            };
          }
          if (kind === 'margin-bar' || kind === 'freehand') {
            return {
              ...d,
              shape: { ...d.shape, anchor: { blockId: newBlockId } as never },
            };
          }
          if (kind === 'freehand-legacy') {
            return { ...d, shape: { ...d.shape, anchorBlock: newBlockId } };
          }
        }
        return current;
      });

      sel.removeAllRanges();
      cancelReattach();
      addToast({ kind: 'info', message: 'Annotation re-attached.' });
    };

    root.addEventListener('mouseup', onMouseUp);
    return () => root.removeEventListener('mouseup', onMouseUp);
  });

  // Delegated click handler for foldable callout chevron buttons.
  $effect(() => {
    const root = articleEl;
    if (!root) return;
    const onClick = (e: MouseEvent) => {
      const btn = (e.target as HTMLElement)?.closest?.('.callout-fold') as HTMLButtonElement | null;
      if (!btn) return;
      const callout = btn.closest('.callout');
      const body = callout?.querySelector<HTMLElement>('.callout-body');
      if (!body) return;
      const open = !body.hasAttribute('hidden');
      if (open) {
        body.setAttribute('hidden', '');
        btn.textContent = '▸';
        btn.setAttribute('aria-label', 'Expand');
      } else {
        body.removeAttribute('hidden');
        btn.textContent = '▾';
        btn.setAttribute('aria-label', 'Collapse');
      }
    };
    root.addEventListener('click', onClick);
    return () => root.removeEventListener('click', onClick);
  });

  // Delegated handler for every link in the article (lib/link-action.ts
  // decides what each one does). The window never follows one itself: a
  // page link would replace the app, and a ctrl/shift/middle click would
  // ask for a new window. A middle click arrives as auxclick; other
  // buttons there (the right one) are the context menu's. The article's
  // data-own-links tells lib/link-guard.ts, which holds every link in the
  // app, to leave the routing of these to this handler.
  $effect(() => {
    const root = articleEl;
    if (!root) return;
    const onLink = (e: MouseEvent) => {
      if (e.type === 'auxclick' && e.button !== 1) return;
      const a = (e.target as Element | null)?.closest?.('a');
      if (!a || !root.contains(a)) return;
      e.preventDefault();
      // A diagram's own links (mermaid `click X href`) go nowhere.
      if (a.closest('.mermaid-block')) return;
      const href = a.getAttribute('href');
      // A link inside an embedded note is relative to that note's folder.
      const base = a.closest('[data-embed-dir]')?.getAttribute('data-embed-dir') ?? get(doc)?.dir;
      const action = linkAction(href, base);
      if (action.kind === 'scroll') {
        // Looked for in the article only (lib/place.ts): getElementById
        // would find the first element on the whole page with that id,
        // which may be the app's. A footnote by its id, a heading by name.
        goToFragment(root, action.id);
      } else if (action.kind === 'open') {
        // A wiki link to an alias names the note that declares it.
        const target = resolveVaultAlias(action.path);
        // Its #section, if any, is where the opened page lands.
        const places = action.fragment
          ? new Map([[target, { kind: 'fragment' as const, text: action.fragment }]])
          : undefined;
        void openPaths([target], { places });
      } else if (action.kind === 'external') {
        openExternal(action.url).catch((err) => {
          addToast({ kind: 'error', message: `Could not open the link: ${String(err)}` });
        });
      }
    };
    root.addEventListener('click', onLink);
    root.addEventListener('auxclick', onLink);
    return () => {
      root.removeEventListener('click', onLink);
      root.removeEventListener('auxclick', onLink);
    };
  });

  // A tab opened at a place (`notes.md:42`, a link's #section) goes there
  // once its page is on screen: after the html is in and laid out, and
  // after anything that restores a reading position (doc.ts waits two
  // frames; this waits three), so the place wins.
  $effect(() => {
    void $placeRequests;
    const currentDoc = $doc;
    const session = $activeSession;
    const root = articleEl;
    if (!currentDoc || !root || !session.pendingPlace) return;
    let frame = 0;
    let left = 3;
    const step = () => {
      if (--left > 0) {
        frame = requestAnimationFrame(step);
        return;
      }
      if (get(activeSession) !== session || !root.isConnected) return;
      // Couldn't go there: back to where this tab was instead.
      if (!applyPendingPlace(session, root)) restoreScroll(session);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  });

  // Carries a reader for the edited markdown, not the text: the document is
  // serialized when the save actually runs (or is flushed), not per keystroke.
  let pendingSave: Debounced<[() => string]> | null = null;

  // Write whatever this tab has pending right now: the debounced autosave if
  // one is waiting, or - when "Save edits automatically" is off - the latest
  // edited text held on the session. Used when leaving edit mode, switching
  // tabs and closing the window, so manual mode loses nothing.
  function flushPendingEdits(session: DocSession): void {
    pendingSave?.flush();
    if (get(settings).autosaveEdits || !get(session.editMode)) return;
    if (session.editConflict || session.discardPendingEdits) return;
    const d = get(session.doc);
    if (!d || session.editedMarkdown === null) return;
    void saveEditedMarkdown(session, d.path, session.editedMarkdown);
  }

  // CSS Custom Highlight API ranges live in a global registry; the
  // HighlightLayer component unmounts when entering edit mode but the
  // ranges it registered persist. Clear them so they don't paint stale
  // highlights over the editor surface.
  function clearPaintedHighlights() {
    if (typeof CSS !== 'undefined' && CSS.highlights) {
      CSS.highlights.clear();
    }
  }

  // Edit mode is per tab, so $editMode also changes when the user merely
  // switches between a tab that's editing and one that isn't. Only a change
  // within the SAME tab is the user entering / leaving edit mode — a switch
  // must not pause watchers or reload anything from disk.
  let lastSessionId: string | null = null;
  let lastEditMode = false;
  $effect(() => {
    const session = $activeSession;
    const on = $editMode;
    if (session.id !== lastSessionId) {
      lastSessionId = session.id;
      lastEditMode = on;
      if (on) clearPaintedHighlights();
      return;
    }
    if (on === lastEditMode) return;
    lastEditMode = on;
    if (on) {
      clearPaintedHighlights();
      void pauseFileWatcher(session);
    } else {
      // Flush any pending autosave so the file on disk reflects the
      // user's final edits, then reload the doc — re-renders article
      // HTML from the new markdown and runs the existing re-anchor
      // pipeline (annotations re-resolve, orphans go to the orphan
      // panel via the standard flow). The stashed editor state belongs
      // to the edit session that just ended.
      flushPendingEdits(session);
      session.editorState = null;
      // Everything below names `session` explicitly: it's async and the
      // user may have switched tabs — or re-entered edit mode — by the time
      // it lands. Wait for the flushed save: if it hit a conflict, the
      // conflict dialog decides what the page shows (reloading now would
      // put the other program's text on screen). Only resume watching if
      // this tab isn't editing again.
      const currentDoc = get(session.doc);
      void (async () => {
        await savesSettled(session);
        if (session.editConflict) return;
        if (session.skipExitReload) {
          session.skipExitReload = false;
          return;
        }
        if (currentDoc) await loadIntoSession(session, currentDoc.path);
        if (!get(session.editMode)) void resumeFileWatcher(session);
      })();
    }
  });

  // Before the active tab changes: write any pending edit-mode autosave to
  // the outgoing tab's file and remember exactly where it was scrolled.
  onDestroy(onBeforeSwitch(async (outgoing) => {
    flushPendingEdits(outgoing);
    if (scrollEl) outgoing.scrollTop = scrollEl.scrollTop;
    // Callers (switch, close, window close) need to know whether that save
    // landed or hit a conflict.
    await savesSettled(outgoing);
  }));

  $effect(() => {
    const currentDoc = $doc;
    if (!currentDoc) {
      pendingSave?.cancel();
      pendingSave = null;
      return;
    }
    const ms = $settings.saveDebounceMs;
    // Bound to this tab and file: a late flush can never write into another.
    const session = get(activeSession);
    pendingSave = debounce((readMarkdown: () => string) => {
      void saveEditedMarkdown(session, currentDoc.path, readMarkdown());
    }, ms);
    const cancel = () => pendingSave?.cancel();
    const flush = () => flushPendingEdits(session);
    session.cancelPendingEdit = cancel;
    session.flushPendingEdit = flush;
    return () => {
      pendingSave?.flush();
      if (session.cancelPendingEdit === cancel) session.cancelPendingEdit = null;
      if (session.flushPendingEdit === flush) session.flushPendingEdit = null;
    };
  });

  function onEditorChange(readMarkdown: () => string) {
    // Only the visible tab's editor receives input.
    const session = get(activeSession);
    // Serialized once, by whichever asks first (the save, or a remounting
    // editor); readMarkdown keeps the text it wrote.
    session.deferEditedMarkdown(readMarkdown);
    // A tab opened "ready to edit" keeps watching its file until the first
    // keystroke; from here on our own saves would come back as reloads.
    if (!session.watcherPaused) void pauseFileWatcher(session);
    // Manual mode ("Save edits automatically" off): keep the latest text on
    // the session only; Save, leaving edit mode, switching tabs and closing
    // write it.
    if (get(settings).autosaveEdits) pendingSave?.(readMarkdown);
  }
</script>

{#if remoteBlocked > 0}
  <div class="remote-bar" role="status">
    <span>
      {remoteBlocked} {remoteBlocked === 1 ? 'picture' : 'pictures'} from the web
      {remoteBlocked === 1 ? 'was' : 'were'} not loaded.
    </span>
    <button onclick={() => allowRemoteImages($doc?.path)}>Show</button>
  </div>
{/if}

<div class="scroll" class:with-marginalia={$settings.marginaliaEnabled} bind:this={scrollEl}>
  {#if $doc === null}
    <div class="empty">
      <p>Open a markdown file to start reading.</p>
      <div class="empty-actions">
        <button class="primary" onclick={() => void newDocument()}>New document</button>
        <button onclick={() => void openViaDialog()}>Open…</button>
      </div>
    </div>
  {:else}
    <!-- Keyed on the tab so switching tabs cross-fades the page in. The
         incoming tab's content is already in memory, so this is a redraw,
         not a reload. -->
    {#key $activeSession.id}
    <div class="content" in:fade={{ duration: reducedMotion() ? 0 : 150 }}>
      <div class="text-frame">
        <!-- The article stays mounted in edit mode (hidden via
             body.edit-mode .viewer { display:none } in edit-mode.css) so
             the minimap, which subscribes to currentViewerRoot and
             mirrors the article's innerHTML, can keep rendering while
             the user edits. The doc store is frozen during edit (file
             watcher paused), so the minimap shows the last-saved view —
             acceptable per design. The companion layers DO unmount in
             edit mode: highlights/notes/marginalia don't anchor cleanly
             to a hidden article, and the editor doesn't need them. -->
        <article class="viewer md-rendered" data-own-links bind:this={articleEl}>
          {@html $doc.html}
        </article>
        {#if !$editMode}
          <MermaidRenderer {articleEl} />
          {#if $settings.editLineNumbers === 'always' && articleEl}
            <ReaderLineNumbers root={articleEl} side={$settings.lineNumbersSide} />
          {:else if $settings.showSourceLines && articleEl}
            <SourceLineHint root={articleEl} />
          {/if}
          <HighlightLayer />
          <NoteLayer />
          <!-- Marginalia hugs the text-frame's right edge (left:100% + 32px
               gap) so the cards live in the close margin instead of pinned
               to the screen edge. Inside text-frame because the cards'
               y-coords are computed in text-frame coordinate space. -->
          <MarginaliaColumn />
        {:else}
          <!-- Keyed on the tab too: two tabs can both be in edit mode, and
               each needs its own editor (restored from its saved state). -->
          <!-- …and on the disk version, so "use the other version" after an
               edit conflict remounts the editor on the reloaded file. -->
          {#if $editorComponent}
            {@const Editor = $editorComponent}
            {#key $activeSession.id + ($doc?.path ?? '') + ($doc?.sha256 ?? '') + ($doc?.loadId ?? '')}
              <Editor
                initialMarkdown={$activeSession.editedMarkdown ?? $doc.markdown}
                diskMarkdown={$activeSession.editedMarkdown == null ? $doc.markdown : undefined}
                onChange={onEditorChange}
                session={$activeSession}
              />
            {/key}
          {/if}
        {/if}
      </div>
      <!-- DrawLayer is a sibling of the text frame so the draw tool can paint
           across the full window width, not just within the text column. -->
      <DrawLayer />
    </div>
    {/key}
  {/if}
</div>

<style>
  /* The page's own box: right of the tab sidebar while it's shown
     (tabs-layout.css), the whole window otherwise. Its clientHeight is exactly the part of the page you can
     see, which the minimap's viewport box mirrors. */
  .scroll {
    position: absolute;
    top: 0;
    left: var(--tab-side-w, 0px);
    right: 0;
    bottom: 0;
    overflow-y: auto;
    overflow-x: hidden;
    display: flex;
    justify-content: center;
    /* Keep flex children at their intrinsic cross-axis (height) so .content grows
       with the text beneath. Without this, default align-items: stretch clamps
       .content to 100vh and the DrawLayer SVG inside ends up viewport-height
       only — meaning you can't draw on content below the first screen. */
    align-items: flex-start;
    /* Reserve space on the right for the minimap (140px wide + 16px gutter) plus
       a comfortable buffer, so centered content doesn't overlap with it on
       typical windows. This also shifts content left from absolute-center,
       reducing the empty margin on the left side. */
    padding-right: 172px;
    /* Navigation happens via the minimap (and wheel/keyboard); native scrollbar is noise. */
    scrollbar-width: none;
    -ms-overflow-style: none;
    /* Room the reading column keeps (see .text-frame). Left: the floating
       buttons, re.marks pill and zoom control end 140px from the page's
       left edge (the window's, or the tab sidebar's); the text starts at
       gutter + the article's 48px padding = 152px. Right, measured from
       the frame's edge: the article's 96px of padding overflow, or, where
       they show, the margin notes (80px gap + the cards (--card-w) + 6px
       air, less the 14px between this padding box and the minimap). */
    --col-gutter: 104px;
    --col-right: 96px;
  }
  /* Margin notes: 280px cards on wide windows, 220px from 1000px up
     (below that there's no room beside a readable column — they hide). */
  @media (min-width: 1000px) {
    .scroll.with-marginalia {
      --card-w: 220px;
      --col-right: 292px;
    }
  }
  @media (min-width: 1440px) {
    .scroll.with-marginalia {
      --card-w: 280px;
      --col-right: 352px;
    }
  }
  .scroll::-webkit-scrollbar {
    display: none;
    width: 0;
    height: 0;
  }
  /* Remote pictures held back: a quiet offer above the page. */
  .remote-bar {
    position: fixed;
    top: 44px;
    left: 50%;
    translate: -50% 0;
    z-index: 120;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 5px 6px 5px 12px;
    border-radius: 999px;
    border: 1px solid var(--glass-border);
    background: color-mix(in srgb, var(--bg-1) 92%, transparent);
    color: var(--fg-1);
    font-family: var(--font-sans);
    font-size: 12px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
  }
  .remote-bar button {
    border: 1px solid var(--glass-border);
    background: var(--accent-soft);
    color: var(--fg-0);
    font-family: inherit;
    font-size: 12px;
    padding: 2px 10px;
    border-radius: 999px;
    cursor: pointer;
  }
  .remote-bar button:hover {
    background: var(--accent);
    color: #fff;
  }

  .empty {
    margin-top: 40vh;
    color: var(--fg-2);
    font-family: var(--font-sans);
    font-size: 14px;
    text-align: center;
  }
  .empty-actions {
    display: flex;
    justify-content: center;
    gap: 8px;
    margin-top: 12px;
  }
  .empty-actions button {
    font: 500 13px var(--font-sans);
    color: var(--fg-1);
    background: var(--glass-fill);
    border: 1px solid var(--glass-border);
    border-radius: 8px;
    padding: 7px 14px;
    cursor: pointer;
  }
  .empty-actions button:hover {
    color: var(--fg-0);
    border-color: var(--accent-soft);
    background: var(--accent-soft);
  }
  .empty-actions button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--bg-0);
    font-weight: 600;
  }
  /* Full-width container so the draw tool can paint anywhere on the canvas. */
  .content {
    position: relative;
    width: 100%;
    min-height: 100vh;
  }
  /* Text column — centered on narrower windows, capped to a max left margin
     on wider ones so content doesn't drift away from the left edge as the
     window grows. The right side absorbs the remaining space (auto margin)
     and the .scroll's right padding reserves the minimap region.
     The width comes from --article-width, set by App.svelte from
     settings.articleWidth. Defaults to 720px before settings hydrate. */
  .text-frame {
    position: relative;
    /* A narrow page (small window, tab sidebar pinned open) narrows the
       text rather than running it under the left-hand buttons, the margin
       notes or the minimap. */
    max-width: min(var(--article-width, 720px), calc(100% - var(--col-gutter) - var(--col-right)));
    width: 100%;
    margin-left: clamp(
      var(--col-gutter),
      min((100% - var(--article-width, 720px)) / 2, 100% - var(--article-width, 720px) - var(--col-right)),
      140px
    );
    margin-right: auto;
  }
  /* Layout only. Content styling lives in src/styles/article.css via the
     `md-rendered` class so the minimap clone gets the same layout. */
  .viewer {
    width: 100%;
    padding: 96px 48px 160px;
  }
</style>
