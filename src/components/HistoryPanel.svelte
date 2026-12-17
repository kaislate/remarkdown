<script lang="ts">
  // The document's version timeline. A round button in the same top-left
  // stack as Contents/Edit opens a list of saved versions grouped by day;
  // picking one opens a preview with the changes it made and buttons to
  // restore or pin it. Everything is plain text (no innerHTML): versions
  // are untrusted document content and the app runs under a CSP.
  import ClockCounterClockwise from 'phosphor-svelte/lib/ClockCounterClockwise';
  import PushPin from 'phosphor-svelte/lib/PushPin';
  import PushPinSimple from 'phosphor-svelte/lib/PushPinSimple';
  import X from 'phosphor-svelte/lib/X';
  import { doc } from '../stores/doc';
  import { activeSession } from '../stores/sessions';
  import { historyOpen } from '../stores/ui';
  import {
    historyState,
    clearHistory,
    loadHistory,
    readVersionContent,
    restoreHistoryVersion,
    toggleVersionPinned,
  } from '../stores/history';
  import type { Version, VersionContent } from '../lib/remd-api';
  import { formatBytes, formatClock, groupByDay, versionTitle, sourceLabel } from '../lib/history-format';
  import { collapseContext, diffLinesFor, summarizeDiff, type DiffLine } from '../lib/history-diff';

  const path = $derived($doc?.path ?? null);
  const available = $derived(path !== null && !$activeSession.isDraft);

  // Refresh when opened, and when the tab switches/document changes while
  // the panel is open (or closes the panel data when there is no file).
  $effect(() => {
    if (!$historyOpen) return;
    if (path && !$activeSession.isDraft) void loadHistory(path);
    else clearHistory();
  });

  // After a save the timeline changes underneath an open panel. The Viewer's
  // saves bump the document's loadId only on reloads, so also refresh when
  // the panel is reopened and when the window regains focus while it is
  // open - cheap and catches autosaves from the open tab.
  $effect(() => {
    if (!$historyOpen || typeof window === 'undefined') return;
    const onFocus = () => {
      if (path && !$activeSession.isDraft) void loadHistory(path);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  });

  let selected = $state<Version | null>(null);
  let previewLoading = $state(false);
  let previewContent = $state<VersionContent | null>(null);
  let previewOlder = $state<VersionContent | null>(null);
  let previewError = $state<string | null>(null);
  let previewToken = 0;

  let viewText = $state(false);

  const groups = $derived(groupByDay($historyState.versions));
  // Compared once (it can be slow), then summed and shortened from that.
  const fullDiff = $derived.by((): DiffLine[] | null => {
    if (!previewContent || !previewOlder) return null;
    return diffLinesFor(previewOlder.markdown, previewContent.markdown);
  });
  const tooDifferent = $derived(!!previewContent && !!previewOlder && fullDiff === null);
  const diff = $derived(fullDiff ? collapseContext(fullDiff) : null);
  const summary = $derived(fullDiff ? summarizeDiff(fullDiff) : { added: 0, removed: 0 });

  async function openPreview(v: Version) {
    if (!path) return;
    const token = ++previewToken;
    selected = v;
    previewLoading = true;
    previewContent = null;
    previewOlder = null;
    previewError = null;
    viewText = false;
    const versions = $historyState.versions;
    const index = versions.findIndex((x) => x.id === v.id);
    // The next entry in the newest-first list is the state just before this
    // version: diffing it -> this one shows what this save changed.
    const older = index >= 0 ? versions[index + 1] : undefined;
    try {
      const [content, olderContent] = await Promise.all([
        readVersionContent(path, v.id),
        older ? readVersionContent(path, older.id) : Promise.resolve(null),
      ]);
      if (token !== previewToken) return;
      previewContent = content;
      previewOlder = olderContent;
    } catch (err) {
      if (token !== previewToken) return;
      previewError = String(err);
    } finally {
      if (token === previewToken) previewLoading = false;
    }
  }

  function closePreview() {
    previewToken += 1;
    selected = null;
    previewContent = null;
    previewOlder = null;
    previewError = null;
    previewLoading = false;
  }

  async function onRestore(v: Version) {
    if (!path) return;
    const ok = await restoreHistoryVersion($activeSession, path, v.id);
    if (ok) {
      closePreview();
      historyOpen.set(false);
    }
  }

  async function onPin(v: Version) {
    if (!path) return;
    await toggleVersionPinned(path, v.id, !v.pinned);
    if (selected?.id === v.id) selected = { ...selected, pinned: !v.pinned };
  }

  function toggle() {
    if (!available) return;
    historyOpen.update((v) => !v);
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    if (selected) {
      e.preventDefault();
      closePreview();
    } else if ($historyOpen) {
      historyOpen.set(false);
    }
  }

  // The click that opens the panel from elsewhere (the menu, the saving
  // guide) bubbles here after the store has flipped: it must not close it.
  let openedAt = -1;
  $effect(() => historyOpen.subscribe((v) => { if (v) openedAt = performance.now(); }));

  function onDocumentClick(e: MouseEvent) {
    if (!$historyOpen || selected) return;
    if (e.timeStamp <= openedAt) return;
    const inside = e.composedPath().some((n) =>
      n instanceof Element && (
        n.classList.contains('history-popover')
        || n.classList.contains('history-button')
      ));
    if (inside) return;
    historyOpen.set(false);
  }

  $effect(() => {
    if (typeof document === 'undefined') return;
    document.addEventListener('click', onDocumentClick);
    return () => document.removeEventListener('click', onDocumentClick);
  });

  const source = (v: Version) => sourceLabel(v.source);
</script>

<svelte:window onkeydown={onKeydown} />

<button
  class="history-button glass glass-pill"
  class:active={$historyOpen}
  aria-label={$historyOpen ? 'Close version history' : 'Version history'}
  aria-expanded={$historyOpen}
  title="Version history"
  onclick={toggle}
  disabled={!available}
>
  <ClockCounterClockwise size={20} weight={$historyOpen ? 'fill' : 'regular'} />
</button>

{#if $historyOpen && available}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="history-popover glass" role="dialog" aria-label="Version history">
    <header>
      <span class="history-title">Version history</span>
      <span class="history-count">{$historyState.versions.length}</span>
    </header>
    {#if $historyState.loading && $historyState.versions.length === 0}
      <div class="history-note">Loading versions…</div>
    {:else if $historyState.error}
      <div class="history-note error">Could not read history: {$historyState.error}</div>
    {:else if $historyState.versions.length === 0}
      <div class="history-note">
        No versions yet. The file is snapshotted when it opens, and every save
        is kept here.
      </div>
    {:else}
      <div class="history-list">
        {#each groups as group (group.key)}
          <div class="day-label">{group.label}</div>
          <ul>
            {#each group.items as v (v.id)}
              <li class="version-row" class:pinned={v.pinned} class:current={previewContent?.version.id === v.id}>
                <button class="version-main" onclick={() => void openPreview(v)} title="Preview changes">
                  <span class="version-top">
                    <span class="version-time">{formatClock(v.savedAtMs)}</span>
                    <span class="version-source">{versionTitle(v)}</span>
                    {#if v.pinned}
                      <span class="pinned-badge">Pinned</span>
                    {/if}
                  </span>
                  <span class="version-meta">
                    {v.source === 'baseline' ? source(v) : sourceLabel(v.source)} · {formatBytes(v.bytes)}
                  </span>
                </button>
                <button
                  class="icon-action"
                  class:on={v.pinned}
                  aria-label={v.pinned ? `Unpin version from ${formatClock(v.savedAtMs)}` : `Pin version from ${formatClock(v.savedAtMs)}`}
                  title={v.pinned ? 'Unpin' : 'Pin'}
                  onclick={(e) => { e.stopPropagation(); void onPin(v); }}
                >
                  {#if v.pinned}<PushPin size={14} weight="fill" />{:else}<PushPinSimple size={14} />{/if}
                </button>
                <button
                  class="restore-action"
                  onclick={(e) => { e.stopPropagation(); void onRestore(v); }}
                >Restore</button>
              </li>
            {/each}
          </ul>
        {/each}
      </div>
    {/if}
    <footer class="history-foot">
      <span>Kept beside the document in its .remarkdown.history folder.</span>
    </footer>
  </div>
{/if}

{#if selected}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="history-scrim" role="presentation" onclick={closePreview}>
    <div
      class="history-modal glass"
      role="dialog"
      aria-modal="true"
      aria-label="Version preview"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
    >
      <header class="modal-head">
        <div>
          <h2>{selected.label ?? versionTitle(selected)}</h2>
          <p class="modal-sub">
            {new Date(selected.savedAtMs).toLocaleString()} · {formatBytes(selected.bytes)}
            {#if selected.pinned} · Pinned{/if}
          </p>
        </div>
        <button class="modal-close" aria-label="Close preview" onclick={closePreview}><X size={16} /></button>
      </header>

      {#if previewLoading}
        <div class="history-note">Loading version…</div>
      {:else if previewError}
        <div class="history-note error">Could not read the version: {previewError}</div>
      {:else if previewContent}
        <div class="preview-toolbar">
          <div class="preview-tabs" role="tablist" aria-label="Preview mode">
            <button
              role="tab"
              aria-selected={!viewText}
              class:on={!viewText}
              disabled={!previewOlder}
              onclick={() => (viewText = false)}
            >Changes</button>
            <button role="tab" aria-selected={viewText} class:on={viewText} onclick={() => (viewText = true)}>Text</button>
          </div>
          {#if !viewText && tooDifferent}
            <span class="diff-against">Too different from the previous version to compare</span>
          {:else if !viewText && previewOlder}
            <span class="diff-summary">
              <span class="added">+{summary.added}</span>
              <span class="removed">−{summary.removed}</span>
              <span class="diff-against">vs previous version</span>
            </span>
          {:else if !previewOlder}
            <span class="diff-against">The first version of this document</span>
          {/if}
        </div>

        {#if viewText || !previewOlder || tooDifferent}
          <pre class="version-text">{previewContent.markdown}</pre>
        {:else if diff}
          <div class="diff-lines" role="region" aria-label="Changes in this version">
            {#each diff as line, i (i)}
              <div class="diff-line {line.kind}">
                <span class="diff-sign" aria-hidden="true">{line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '}</span>
                <span class="diff-text">{line.text}</span>
              </div>
            {/each}
          </div>
        {/if}

        <footer class="modal-actions">
          <button class="pin-btn" aria-pressed={selected.pinned} onclick={() => void onPin(selected!)}>
            {#if selected.pinned}<PushPin size={14} weight="fill" /> Pinned{:else}<PushPinSimple size={14} /> Pin{/if}
          </button>
          <span class="spacer"></span>
          <button onclick={closePreview}>Close</button>
          <button class="primary" onclick={() => void onRestore(selected!)}>Restore this version</button>
        </footer>
      {/if}
    </div>
  </div>
{/if}

<style>
  /* Fifth in the top-left stack: hamburger (14), Edit (60), Contents (106),
     Reader (152), History (198). */
  .history-button {
    position: fixed;
    top: calc(198px + var(--chrome-inset-top));
    left: 14px;
    width: 38px;
    height: 38px;
    display: grid;
    place-items: center;
    color: var(--fg-1);
    cursor: pointer;
    padding: 0;
    z-index: 100;
    transition:
      opacity 0.2s ease,
      color 0.2s ease,
      transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1),
      border-color 0.2s ease,
      background 0.2s ease;
  }
  .history-button:hover:not(:disabled) {
    color: var(--accent);
    border-color: var(--accent-soft);
    background: rgba(139, 127, 255, 0.08);
    transform: scale(1.05);
  }
  .history-button.active {
    color: var(--accent);
    border-color: var(--accent-soft);
    background: rgba(139, 127, 255, 0.12);
  }
  .history-button:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .history-popover {
    position: fixed;
    top: calc(198px + var(--chrome-inset-top));
    left: 60px;
    z-index: 110;
    width: min(360px, calc(100vw - 80px));
    max-height: min(62vh, 560px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: historyIn 0.18s ease-out;
  }
  @keyframes historyIn {
    from { opacity: 0; transform: translateX(-6px); }
    to   { opacity: 1; transform: translateX(0); }
  }
  .history-popover header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 10px 14px 8px;
    border-bottom: 1px solid var(--glass-border);
  }
  .history-title {
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    color: var(--fg-2);
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .history-count {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg-2);
    font-variant-numeric: tabular-nums;
  }
  .history-list {
    overflow-y: auto;
    flex: 1;
    padding: 4px 0 6px;
  }
  .day-label {
    font-family: var(--font-sans);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--fg-2);
    padding: 8px 14px 4px;
  }
  .history-list ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .version-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px 2px 8px;
    margin: 1px 8px;
    border-radius: 8px;
  }
  .version-row:hover { background: var(--accent-soft); }
  .version-row.pinned { background: rgba(255, 210, 90, 0.06); }
  .version-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    text-align: left;
    background: transparent;
    border: 0;
    padding: 5px 6px;
    color: var(--fg-0);
    cursor: pointer;
    font-family: var(--font-sans);
  }
  .version-main:focus-visible,
  .history-popover button:focus-visible,
  .history-modal button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .version-top {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .version-time {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg-1);
    font-variant-numeric: tabular-nums;
  }
  .version-source {
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pinned-badge {
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #ffd25a;
    border: 1px solid rgba(255, 210, 90, 0.4);
    border-radius: 4px;
    padding: 1px 4px;
    flex-shrink: 0;
  }
  .version-meta {
    font-size: 11px;
    color: var(--fg-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .icon-action {
    width: 26px;
    height: 26px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-2);
    cursor: pointer;
    flex-shrink: 0;
  }
  .icon-action:hover { color: var(--accent); background: var(--accent-soft); }
  .icon-action.on { color: #ffd25a; }
  .restore-action {
    font-family: var(--font-sans);
    font-size: 11px;
    color: var(--fg-1);
    background: transparent;
    border: 1px solid var(--glass-border);
    border-radius: 6px;
    padding: 4px 8px;
    cursor: pointer;
    flex-shrink: 0;
  }
  .restore-action:hover { color: var(--accent); border-color: var(--accent-soft); background: var(--accent-soft); }
  .history-note {
    padding: 14px;
    font-family: var(--font-sans);
    font-size: 13px;
    color: var(--fg-1);
    line-height: 1.45;
  }
  .history-note.error { color: #ff8f8f; }
  .history-foot {
    padding: 8px 14px;
    border-top: 1px solid var(--glass-border);
    font-family: var(--font-sans);
    font-size: 11px;
    color: var(--fg-2);
  }

  .history-scrim {
    position: fixed;
    inset: 0;
    z-index: 340;
    background: rgba(0, 0, 0, 0.5);
    display: grid;
    place-items: center;
    -webkit-backdrop-filter: blur(2px);
    backdrop-filter: blur(2px);
  }
  .history-modal {
    width: min(760px, 92vw);
    max-height: 84vh;
    display: flex;
    flex-direction: column;
    background: linear-gradient(var(--bg-1), var(--bg-1)), var(--glass-fill);
    overflow: hidden;
  }
  .modal-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 18px 10px;
    border-bottom: 1px solid var(--glass-border);
  }
  .modal-head h2 {
    margin: 0;
    font-family: var(--font-sans);
    font-size: 16px;
    font-weight: 600;
    color: var(--fg-0);
  }
  .modal-sub {
    margin: 3px 0 0;
    font-family: var(--font-sans);
    font-size: 11px;
    color: var(--fg-2);
  }
  .modal-close {
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-1);
    cursor: pointer;
  }
  .modal-close:hover { background: var(--accent-soft); color: var(--accent); }
  .preview-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 18px;
    border-bottom: 1px solid var(--glass-border);
    font-family: var(--font-sans);
    font-size: 12px;
  }
  .preview-tabs {
    display: inline-flex;
    border: 1px solid var(--glass-border);
    border-radius: 8px;
    overflow: hidden;
  }
  .preview-tabs button {
    font: 500 12px var(--font-sans);
    color: var(--fg-1);
    background: transparent;
    border: 0;
    padding: 5px 10px;
    cursor: pointer;
  }
  .preview-tabs button + button { border-left: 1px solid var(--glass-border); }
  .preview-tabs button.on { background: var(--accent-soft); color: var(--fg-0); }
  .preview-tabs button:disabled { opacity: 0.4; cursor: default; }
  .diff-summary { display: inline-flex; align-items: center; gap: 8px; font-family: var(--font-mono); font-size: 11px; }
  .diff-summary .added { color: #7ddc8a; }
  .diff-summary .removed { color: #ff8f8f; }
  .diff-against { font-family: var(--font-sans); color: var(--fg-2); }
  .diff-lines, .version-text {
    flex: 1;
    overflow: auto;
    padding: 10px 18px;
    margin: 0;
  }
  .version-text {
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.55;
    color: var(--fg-0);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .diff-lines {
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.55;
  }
  .diff-line {
    display: flex;
    gap: 8px;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--fg-1);
    border-radius: 3px;
    padding: 0 4px;
  }
  .diff-line.add { background: rgba(80, 190, 100, 0.12); color: #a9e8b2; }
  .diff-line.remove { background: rgba(230, 90, 90, 0.12); color: #ffb3b3; }
  .diff-sign { width: 1ch; flex-shrink: 0; opacity: 0.7; user-select: none; }
  .diff-text { flex: 1; min-width: 0; }
  .modal-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 18px 12px;
    border-top: 1px solid var(--glass-border);
  }
  .modal-actions .spacer { flex: 1; }
  .modal-actions button {
    font-family: var(--font-sans);
    font-size: 12px;
    color: var(--fg-1);
    background: transparent;
    border: 1px solid var(--glass-border);
    border-radius: 7px;
    padding: 6px 11px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .modal-actions button:hover { color: var(--fg-0); border-color: var(--accent-soft); background: var(--accent-soft); }
  .modal-actions button.primary {
    color: var(--bg-0);
    background: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }
  .modal-actions button.primary:hover { filter: brightness(1.08); background: var(--accent); color: var(--bg-0); }
  .modal-actions button.pin-btn[aria-pressed='true'] { color: #ffd25a; border-color: rgba(255, 210, 90, 0.4); }
</style>
