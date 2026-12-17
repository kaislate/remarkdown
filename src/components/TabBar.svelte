<script lang="ts">
  // Tabs: one per open document (session), either along the top between
  // the wordmark and the window controls (flat, Notepad-style) or as a
  // sidebar down the left edge (settings.tabPosition). They sit on the
  // window's own background like the rest of the floating chrome: no title
  // band, and the menu button and wordmark look the same with or without
  // tabs. Top tabs float over the page; once it has scrolled, a soft
  // frosted fade behind them keeps text passing underneath from clashing.
  // The body classes set below let the page and the floating chrome make
  // room for the sidebar (see styles/tabs-layout.css).
  //
  // The strip's empty space stays a window-drag region (and double-click
  // still maximises), like the .titlebar-drag band underneath it.
  //
  // Motion: tabs grow in / shrink out (rows slide in / out on the left),
  // neighbours glide (flip), and the accent line slides to the active tab.
  // All of it collapses to instant under prefers-reduced-motion.
  import { get, readable } from 'svelte/store';
  import { flip } from 'svelte/animate';
  import { backOut, cubicIn } from 'svelte/easing';
  import { tick } from 'svelte';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { activeSession, sessions, sessionPath, type DocSession } from '../stores/sessions';
  import {
    activateSession,
    closeSession,
    closeOtherSessions,
    closeSessionsAfter,
    cycleSession,
    moveSession,
    runBeforeSwitch,
    samePath,
    shownTab,
  } from '../stores/tabs';
  import { openPaths, openViaDialog } from '../lib/open-files';
  import { doc } from '../stores/doc';
  import { chooseVault, closeVault, refreshVault, vaultFiles, vaultRoot } from '../stores/vault';
  import { treeOf, type TreeNode } from '../lib/vault-tree';
  import { showInFolder, copyPath } from '../lib/file-actions';
  import { openDocumentWindow } from '../lib/tauri-api';
  import { addToast } from '../stores/toasts';
  import { savesSettled } from '../lib/edit-save';
  import { hasSaveFailed } from '../lib/save';
  import { settings, updateSettings } from '../stores/settings';
  import { activeModal } from '../stores/modals';
  import { readerMode } from '../stores/reader-mode';
  import { viewerScroll } from '../stores/viewport';
  import { isToggleTabsKey, toggleTabsShown } from '../lib/tab-visibility';
  import ContextMenu, { type ContextMenuEntry } from './ContextMenu.svelte';

  interface TabItem {
    session: DocSession;
    path: string;
  }

  // Sessions with a document (loaded, or reopened and waiting to load), kept
  // in sync with each session's own doc store (a tab's path can change when
  // its file is reloaded).
  const tabItems = readable<TabItem[]>([], (set) => {
    let docUnsubs: Array<() => void> = [];
    const unsubList = sessions.subscribe((list) => {
      docUnsubs.forEach((u) => u());
      const update = () => {
        set(
          list
            .map((session) => ({ session, path: sessionPath(session) }))
            .filter((x): x is TabItem => x.path !== null),
        );
      };
      docUnsubs = list.map((s) => s.doc.subscribe(update));
      update();
    });
    return () => {
      unsubList();
      docUnsubs.forEach((u) => u());
    };
  });

  // Shown unless turned off (menu / Ctrl+Shift+B); with one document only
  // in tabs mode, and not if the user hides a lone tab.
  const visible = $derived(
    $settings.showTabs && (
      $tabItems.length > 1
      || ($settings.openMode === 'tabs' && $tabItems.length === 1 && !$settings.hideSingleTab)
    ),
  );
  const left = $derived($settings.tabPosition === 'left');
  const pinned = $derived($settings.tabSidebarPinned);

  // Layout signals for the rest of the window: the page starts right of the
  // sidebar and the floating buttons move over; the editor's toolbar sticks
  // below top tabs.
  $effect(() => {
    const body = document.body;
    body.classList.toggle('has-tabs', visible);
    body.classList.toggle('tabs-left', visible && left);
    body.classList.toggle('tab-sidebar-pinned', visible && left && pinned);
    // The rail of files takes the left strip too (styles/tabs-layout.css),
    // so the floating buttons and the page move clear of it.
    body.classList.toggle('vault-rail', $vaultRoot !== null);
    return () =>
      body.classList.remove('has-tabs', 'tabs-left', 'tab-sidebar-pinned', 'vault-rail');
  });

  // The frosted fade behind top tabs shows only while the page is scrolled
  // (at the top there's nothing under the tabs but the background).
  let scrolled = $state(false);
  $effect(() => {
    const el = $viewerScroll;
    if (!el) return;
    const check = () => { scrolled = el.scrollTop > 2; };
    check();
    el.addEventListener('scroll', check, { passive: true });
    return () => el.removeEventListener('scroll', check);
  });

  // People who don't know what markdown is shouldn't have to see ".md".
  function label(path: string): string {
    const base = path.split(/[\\/]/).pop() ?? path;
    return base.replace(/\.(md|markdown)$/i, '');
  }

  // The sidebar's badge: the first letter or digit of the name.
  function initial(name: string): string {
    const ch = name.match(/[\p{L}\p{N}]/u)?.[0] ?? name.charAt(0);
    return ch.toLocaleUpperCase();
  }

  function reducedMotion(): boolean {
    return typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  }

  // Top tabs grow sideways; sidebar rows slide open downwards.
  function grow(node: HTMLElement) {
    if (reducedMotion()) return { duration: 0 };
    if (left) {
      const h = node.offsetHeight;
      return {
        duration: 180,
        easing: backOut,
        css: (t: number) => `max-height: ${Math.max(0, t) * h}px; opacity: ${Math.min(1, t)}; transform: translateY(${(1 - t) * -6}px);`,
      };
    }
    const w = node.offsetWidth;
    return {
      duration: 180,
      easing: backOut,
      css: (t: number) => `max-width: ${Math.max(0, t) * w}px; opacity: ${Math.min(1, t)};`,
    };
  }

  function shrink(node: HTMLElement) {
    if (reducedMotion()) return { duration: 0 };
    if (left) {
      const h = node.offsetHeight;
      return {
        duration: 140,
        easing: cubicIn,
        css: (t: number) => `max-height: ${t * h}px; opacity: ${t};`,
      };
    }
    const w = node.offsetWidth;
    return {
      duration: 140,
      easing: cubicIn,
      css: (t: number) => `max-width: ${t * w}px; opacity: ${t};`,
    };
  }

  const flipDuration = () => (reducedMotion() ? 0 : 160);

  // --- Accent line (top tabs) ---------------------------------------------
  let stripEl = $state<HTMLDivElement | null>(null);
  const tabEls: Record<string, HTMLElement> = {};
  let indicator = $state({ x: 0, w: 0, shown: false });
  let overflowing = $state(false);

  function measure() {
    const el = tabEls[get(shownTab).id];
    if (!el || !stripEl || left) {
      indicator = { ...indicator, shown: false };
      return;
    }
    indicator = { x: el.offsetLeft + 10, w: Math.max(0, el.offsetWidth - 20), shown: true };
    overflowing = stripEl.scrollWidth > stripEl.clientWidth + 1;
  }

  $effect(() => {
    void $shownTab;
    void $tabItems;
    void left;
    if (!visible) return;
    void tick().then(() => {
      measure();
      tabEls[get(shownTab).id]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
  });

  // Tabs grow / shrink / get squeezed — keep the accent line glued on.
  $effect(() => {
    if (!stripEl || typeof ResizeObserver === 'undefined') return;
    const items = $tabItems;
    // Forget elements of closed tabs (bind:this leaves them as null).
    const live = new Set(items.map((t) => t.session.id));
    for (const id of Object.keys(tabEls)) if (!live.has(id) || !tabEls[id]) delete tabEls[id];
    const ro = new ResizeObserver(() => measure());
    ro.observe(stripEl);
    for (const el of Object.values(tabEls)) if (el) ro.observe(el);
    return () => ro.disconnect();
  });

  // --- Interaction --------------------------------------------------------
  function onTabClick(item: TabItem) {
    void activateSession(item.session.id);
  }

  function onClose(e: MouseEvent, item: TabItem) {
    e.stopPropagation();
    void closeSession(item.session.id);
  }

  function onAuxClick(e: MouseEvent, item: TabItem) {
    if (e.button !== 1) return;
    e.preventDefault();
    void closeSession(item.session.id);
  }

  // --- Drag: reorder, or out of the window (it opens in one) --------------
  let dragId = $state<string | null>(null);
  let dropAt = $state<{ id: string; after: boolean } | null>(null);
  let droppedInBar = false;
  // The pointer left the window during the drag (engines differ on what the
  // dragend coordinates say), and Esc cancels rather than detaches.
  let dragOutside = false;
  let dragCancelled = false;

  function onDragStart(e: DragEvent, item: TabItem) {
    dragId = item.session.id;
    droppedInBar = false;
    dragOutside = false;
    dragCancelled = false;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', item.path);
    }
  }

  function onDragOver(e: DragEvent, item: TabItem) {
    if (!dragId) return;
    if (dragId === item.session.id) {
      // Over itself: no place to drop.
      dropAt = null;
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    dropAt = {
      id: item.session.id,
      after: left ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2,
    };
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    droppedInBar = true;
    if (dragId && dropAt && dropAt.id !== dragId) moveSession(dragId, dropAt.id, dropAt.after);
    dragId = null;
    dropAt = null;
  }

  function onDragEnd(e: DragEvent) {
    const id = dragId;
    const dropped = droppedInBar;
    const cancelled = dragCancelled;
    // Dropped outside the window. WebKit may keep the last in-window
    // coordinates, so leaving the window is tracked as it happens; Chromium
    // zeroes them, so those count too.
    const outside =
      dragOutside ||
      e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight;
    dragId = null;
    dropAt = null;
    if (id && !dropped && !cancelled && outside) void detachTab(id);
  }

  function onWindowDragLeave(e: DragEvent) {
    if (dragId && e.relatedTarget === null) dragOutside = true;
  }

  function onWindowDragOver() {
    if (dragId) dragOutside = false;
  }

  function onWindowDragKeydown(e: KeyboardEvent) {
    if (dragId && e.key === 'Escape') dragCancelled = true;
  }

  // Opens the tab in a window of its own and closes it here. Its pending work
  // is written first: the new window reads the file from disk. A tab with a
  // failed save or a conflict is not moved (its text exists only here).
  const detaching = new Set<string>();
  async function detachTab(id: string) {
    if (detaching.has(id)) return;
    const session = get(sessions).find((s) => s.id === id);
    const path = session ? sessionPath(session) : null;
    if (!session || !path || session.closed) return;
    detaching.add(id);
    try {
      await savesSettled(session);
      if (session === get(activeSession)) await runBeforeSwitch();
      if (session.editConflict || session.sidecarConflict || hasSaveFailed(session)) {
        addToast({ kind: 'warning', message: 'This tab has changes that are not saved yet: settle them first.' });
        return;
      }
      await openDocumentWindow(path);
      await closeSession(id);
    } catch (e) {
      addToast({ kind: 'error', message: `Could not open it in a new window: ${String(e)}` });
    } finally {
      detaching.delete(id);
    }
  }

  // --- Tab colours --------------------------------------------------------
  const TAB_COLORS: ReadonlyArray<[string, string]> = [
    ['Yellow', '#ffd25a'],
    ['Lilac', '#8b7fff'],
    ['Mint', '#5fd1a6'],
    ['Sky', '#6fb6ff'],
    ['Rose', '#ff8b8b'],
    ['Amber', '#ffb26f'],
  ];

  function setColor(id: string, color: string | null) {
    sessions.update((list) => {
      const s = list.find((x) => x.id === id);
      if (s) s.color = color;
      return [...list];
    });
  }

  function onTabKeydown(e: KeyboardEvent, index: number) {
    const tabs = Array.from(stripEl?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
    const next = left ? 'ArrowDown' : 'ArrowRight';
    const prev = left ? 'ArrowUp' : 'ArrowLeft';
    if (e.key === next || e.key === prev) {
      e.preventDefault();
      tabs[(index + (e.key === next ? 1 : -1) + tabs.length) % tabs.length]?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const item = $tabItems[index];
      if (item) void activateSession(item.session.id);
    }
  }

  function onWheel(e: WheelEvent) {
    if (!stripEl || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    stripEl.scrollLeft += e.deltaY;
    e.preventDefault();
  }

  // Window shortcuts. Ignored while typing in a form field; the editor
  // surface (contenteditable) doesn't bind these, so they work there too.
  function onWindowKeydown(e: KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    // A dialog owns the keyboard (e.g. "Clear all annotations?" confirms on
    // Enter — switching tabs underneath it would aim it at another doc).
    if (e.defaultPrevented || get(activeModal)) return;
    if (isToggleTabsKey(e)) {
      e.preventDefault();
      if (!e.repeat) toggleTabsShown();
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
    const key = e.key.toLowerCase();
    if (e.key === 'Tab') {
      e.preventDefault();
      void cycleSession(e.shiftKey ? -1 : 1);
    } else if (get(readerMode)) {
      // Reader mode shows nothing but the page: Ctrl+Tab (above) still
      // flips between documents, but nothing closes or opens tabs out of
      // sight.
      return;
    } else if (key === 'w' && !e.shiftKey) {
      e.preventDefault();
      if (e.repeat) return; // holding Ctrl+W must not close tab after tab
      const shown = get(shownTab);
      if (sessionPath(shown) === null) return;
      void closeSession(shown.id);
    }
  }

  // Empty strip space drags the window. Like TitleBar, only start the OS
  // drag once the pointer actually moves, so double-click (maximise) still
  // reaches us.
  function onBarPointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.tab, .new-tab')) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const onMove = (m: PointerEvent) => {
      const dx = m.clientX - startX;
      const dy = m.clientY - startY;
      if (dx * dx + dy * dy < 16) return;
      cleanup();
      void Promise.resolve().then(() => getCurrentWindow().startDragging()).catch(() => {});
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
  }

  function onBarDoubleClick(e: MouseEvent) {
    if ((e.target as HTMLElement).closest('.tab, .new-tab')) return;
    void Promise.resolve().then(() => getCurrentWindow().toggleMaximize()).catch(() => {});
  }

  // --- Right-click menu ---------------------------------------------------
  let menu = $state.raw<{ item: TabItem; x: number; y: number } | null>(null);

  function onTabContextMenu(e: MouseEvent, item: TabItem) {
    e.preventDefault();
    menu = { item, x: e.clientX, y: e.clientY };
  }

  function menuItems(item: TabItem): ContextMenuEntry[] {
    const list = $tabItems;
    const i = list.findIndex((t) => t.session.id === item.session.id);
    const id = item.session.id;
    return [
      { label: 'Close', hint: 'Middle-click', onSelect: () => void closeSession(id) },
      { label: 'Close others', disabled: list.length < 2, onSelect: () => void closeOtherSessions(id) },
      {
        label: left ? 'Close tabs below' : 'Close tabs to the right',
        disabled: i < 0 || i === list.length - 1,
        onSelect: () => void closeSessionsAfter(id),
      },
      'separator',
      ...TAB_COLORS.map(([name, hex]): ContextMenuEntry => ({
        label: `${name}${item.session.color === hex ? ' ·' : ''}`,
        onSelect: () => setColor(id, hex),
      })),
      ...(item.session.color
        ? [{ label: 'No colour', onSelect: () => setColor(id, null) } as ContextMenuEntry]
        : []),
      'separator',
      { label: 'Show in folder', onSelect: () => void showInFolder(item.path) },
      { label: 'Copy path', onSelect: () => void copyPath(item.path) },
    ];
  }

  function togglePinned() {
    updateSettings({ tabSidebarPinned: !pinned });
  }

  // --- Vault files --------------------------------------------------------
  // The vault as a tree above the tabs (in either layout: with top tabs the
  // sidebar is just a rail in the page's left margin, opening on hover).
  // Folders start open; a click folds one.
  const tree = $derived(treeOf($vaultFiles));
  let folded = $state<Set<string>>(new Set());

  // Folds belong to one vault.
  $effect(() => {
    void $vaultRoot;
    folded = new Set();
  });

  function toggleFolder(key: string): void {
    const next = new Set(folded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    folded = next;
  }

  // What is shown: the tree in order, folds respected, at most this many rows
  // (a 20,000-note vault must not put 20,000 buttons in the page).
  const MAX_ROWS = 500;
  interface VaultRow { key: string; name: string; path: string | null; depth: number }
  const rows = $derived.by((): VaultRow[] => {
    const out: VaultRow[] = [];
    const walk = (nodes: TreeNode[], prefix: string, depth: number): void => {
      for (const node of nodes) {
        if (out.length >= MAX_ROWS) return;
        if (node.path === null) {
          const key = `${prefix}${node.name}/`;
          out.push({ key, name: node.name, path: null, depth });
          if (!folded.has(key)) walk(node.children, key, depth + 1);
        } else {
          out.push({ key: node.path, name: node.name, path: node.path, depth });
        }
      }
    };
    walk(tree, '', 0);
    return out;
  });
  const tooMany = $derived(rows.length >= MAX_ROWS);

  // One tab stop for the whole list; the arrow keys move through it.
  let focusedRow = $state(0);
  function onRowKeydown(e: KeyboardEvent, i: number): void {
    const go = (to: number): void => {
      focusedRow = to;
      void Promise.resolve().then(() => treeEl?.querySelector<HTMLElement>(`[data-row="${to}"]`)?.focus());
    };
    if (e.key === 'ArrowDown') go(Math.min(rows.length - 1, i + 1));
    else if (e.key === 'ArrowUp') go(Math.max(0, i - 1));
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(rows.length - 1);
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      (e.currentTarget as HTMLElement).click();
    }
  }
  let treeEl = $state<HTMLElement | null>(null);
</script>

<svelte:window
  onkeydown={(e) => { onWindowKeydown(e); onWindowDragKeydown(e); }}
  ondragleave={onWindowDragLeave}
  ondragover={onWindowDragOver}
/>

{#snippet closeButton(item: TabItem)}
  <button
    class="close"
    aria-label={`Close ${label(item.path)}`}
    tabindex="-1"
    onclick={(e) => onClose(e, item)}
  >
    <span aria-hidden="true">&#x00D7;</span>
  </button>
{/snippet}

{#if visible && !left}
    <!-- Purely a backdrop for text scrolling under the tabs: never takes
         the pointer, so the drag region underneath keeps working. -->
    <div class="tab-haze" class:shown={scrolled} aria-hidden="true"></div>

    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="tabbar"
      onpointerdown={onBarPointerDown}
      ondblclick={onBarDoubleClick}
    >
      <!-- Not ".strip": global edit/reader-mode rules hide the colour strip
           by that class name. -->
      <div
        class="tab-strip"
        class:overflowing
        role="tablist"
        aria-label="Open documents"
        aria-orientation="horizontal"
        bind:this={stripEl}
        onwheel={onWheel}
      >
        {#each $tabItems as item, i (item.session.id)}
          {@const active = item.session === $shownTab}
          <div
            class="tab"
            class:active
            class:drop-before={dropAt?.id === item.session.id && !dropAt.after}
            class:drop-after={dropAt?.id === item.session.id && dropAt.after}
            role="tab"
            tabindex={active ? 0 : -1}
            aria-selected={active}
            title={item.path}
            draggable="true"
            bind:this={tabEls[item.session.id]}
            onclick={() => onTabClick(item)}
            onauxclick={(e) => onAuxClick(e, item)}
            onmousedown={(e) => { if (e.button === 1) e.preventDefault(); }}
            oncontextmenu={(e) => onTabContextMenu(e, item)}
            onkeydown={(e) => onTabKeydown(e, i)}
            ondragstart={(e) => onDragStart(e, item)}
            ondragover={(e) => onDragOver(e, item)}
            ondrop={onDrop}
            ondragend={onDragEnd}
            in:grow
            out:shrink
            animate:flip={{ duration: flipDuration() }}
          >
            {#if item.session.color}
              <span class="tab-color" style:background={item.session.color} aria-hidden="true"></span>
            {/if}
            <span class="label">{label(item.path)}</span>
            {@render closeButton(item)}
          </div>
        {/each}
        <span
          class="indicator"
          class:shown={indicator.shown}
          style:transform={`translateX(${indicator.x}px)`}
          style:width={`${indicator.w}px`}
          aria-hidden="true"
        ></span>
      </div>
      <button
        class="new-tab"
        aria-label="Open a file in a new tab"
        title="Open a file"
        onclick={() => void openViaDialog()}
      >
        <span aria-hidden="true">+</span>
      </button>
    </div>
{/if}

{#if $vaultRoot || (visible && left)}
  <!-- Not ".rail": global edit/reader-mode rules hide the tool rail by
       that class name. Shown with no tabs too, for the vault's files: a rail
       in the page's left margin that opens on hover (pinned only with tabs
       on the left, where the page makes room for it). -->
  <nav class="tab-sidebar" class:pinned={visible && left && pinned} aria-label={$vaultRoot ? 'Files and tabs' : 'Tabs'}>
    {#if $vaultRoot}
      <div class="vault-files">
        <div class="vault-head">
          <span class="vault-glyph" aria-hidden="true">▤</span>
          <span class="label">Files</span>
          <button class="mini" aria-label="Refresh the file list" title="Refresh" onclick={() => void refreshVault()}>&#x21bb;</button>
          <button class="mini" aria-label="Open another folder" title="Open another folder" onclick={() => void chooseVault()}>&#x2026;</button>
          <button class="mini" aria-label="Close the vault" title="Close the vault" onclick={closeVault}>&#x00d7;</button>
        </div>
        <div class="tree" bind:this={treeEl} role="list" aria-label="Files">
          {#each rows as row, i (row.key)}
            {#if row.path === null}
              <button
                class="side-row tree-row"
                data-row={i}
                style:--depth={row.depth}
                tabindex={i === focusedRow ? 0 : -1}
                aria-expanded={!folded.has(row.key)}
                onclick={() => toggleFolder(row.key)}
                onkeydown={(e) => onRowKeydown(e, i)}
                onfocus={() => (focusedRow = i)}
              >
                <span class="tree-twisty" aria-hidden="true">{folded.has(row.key) ? '▸' : '▾'}</span>
                <span class="label">{row.name}</span>
              </button>
            {:else}
              <button
                class="side-row tree-row"
                data-row={i}
                class:active={!!$doc && row.path !== null && samePath($doc.path, row.path)}
                style:--depth={row.depth}
                tabindex={i === focusedRow ? 0 : -1}
                title={row.path}
                onclick={() => row.path && void openPaths([row.path])}
                onkeydown={(e) => onRowKeydown(e, i)}
                onfocus={() => (focusedRow = i)}
              >
                <span class="label">{row.name}</span>
              </button>
            {/if}
          {/each}
          {#if tooMany}
            <p class="tree-more">The first {MAX_ROWS} are shown.</p>
          {/if}
        </div>
      </div>
    {/if}
    {#if visible && left}
      <div
        class="side-list"
        role="tablist"
        aria-label="Open documents"
        aria-orientation="vertical"
        bind:this={stripEl}
      >
        {#each $tabItems as item, i (item.session.id)}
          {@const active = item.session === $shownTab}
          {@const name = label(item.path)}
          <div
            class="tab side-tab"
            class:active
            class:drop-before={dropAt?.id === item.session.id && !dropAt.after}
            class:drop-after={dropAt?.id === item.session.id && dropAt.after}
            role="tab"
            tabindex={active ? 0 : -1}
            aria-selected={active}
            title={item.path}
            draggable="true"
            bind:this={tabEls[item.session.id]}
            onclick={() => onTabClick(item)}
            onauxclick={(e) => onAuxClick(e, item)}
            onmousedown={(e) => { if (e.button === 1) e.preventDefault(); }}
            oncontextmenu={(e) => onTabContextMenu(e, item)}
            onkeydown={(e) => onTabKeydown(e, i)}
            ondragstart={(e) => onDragStart(e, item)}
            ondragover={(e) => onDragOver(e, item)}
            ondrop={onDrop}
            ondragend={onDragEnd}
            in:grow
            out:shrink
            animate:flip={{ duration: flipDuration() }}
          >
            <span
              class="tab-initial"
              class:colored={!!item.session.color}
              style:--tab-color={item.session.color ?? 'transparent'}
              aria-hidden="true">{initial(name)}</span>
            <span class="label">{name}</span>
            {@render closeButton(item)}
          </div>
        {/each}
        <button
          class="side-row side-new"
          aria-label="Open a file in a new tab"
          title="Open a file"
          onclick={() => void openViaDialog()}
        >
          <span class="tab-initial" aria-hidden="true">+</span>
          <span class="label">Open a file</span>
        </button>
      </div>
      <button
        class="side-row pin-toggle"
        aria-label={pinned ? 'Collapse the sidebar' : 'Keep the sidebar open'}
        aria-pressed={pinned}
        title={pinned ? 'Collapse the sidebar' : 'Keep the sidebar open'}
        onclick={togglePinned}
      >
        <span class="pin-icon" aria-hidden="true">
          <svg viewBox="0 0 16 16">
            <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
            <path d="M6 2.5v11" />
            {#if pinned}
              <path d="M11 6l-2 2 2 2" />
            {:else}
              <path d="M9 6l2 2-2 2" />
            {/if}
          </svg>
        </span>
        <span class="label">{pinned ? 'Collapse' : 'Keep open'}</span>
      </button>
    {/if}
  </nav>
{/if}

{#if menu}
  <ContextMenu
    x={menu.x}
    y={menu.y}
    label={`${label(menu.item.path)} actions`}
    items={menuItems(menu.item)}
    onclose={() => (menu = null)}
  />
{/if}

<style>
  /* Behind top tabs while the page is scrolled: the text passing under
     them is frosted and faded out, so there's never a bar — at the top of
     the page there's nothing here at all. Below the drag region (z:50)
     and everything that sits on the top edge. */
  .tab-haze {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    height: 62px;
    z-index: 49;
    pointer-events: none;
    /* Solid enough to read the tab names over by their bottom edge (y=34),
       then fading out over the next ~25px. */
    background: color-mix(in srgb, var(--bg-0) 92%, transparent);
    -webkit-backdrop-filter: blur(10px);
    backdrop-filter: blur(10px);
    -webkit-mask-image: linear-gradient(to bottom, #000 58%, transparent);
    mask-image: linear-gradient(to bottom, #000 58%, transparent);
    opacity: 0;
    transition: opacity 0.2s ease;
  }
  .tab-haze.shown {
    opacity: 1;
  }

  /* ---- Top tabs ---------------------------------------------------------- */
  /* Up on the window buttons' line (centred at y=19), right of where the
     wordmark ends when it unfolds to "remarkdown" on hover; left of the
     window controls. */
  .tabbar {
    position: fixed;
    top: 4px;
    left: 174px;
    right: 140px;
    height: 30px;
    /* Above .titlebar-drag (z:50) whose job it takes over here; below the
       menu backdrop (z:125) so an open menu dims it. */
    z-index: 55;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 0 4px;
    box-sizing: border-box;
  }
  /* On Linux the wordmark's font is whatever the desktop has, so how far
     it unfolds is measured (GlassMenu.svelte), and the strip starts that
     far along plus about the gap it has on Windows, if that is past 174px. */
  :global(body.platform-linux) .tabbar {
    left: max(174px, calc(var(--wordmark-unfolded-right, 0px) + 10px));
  }

  .tab-strip {
    position: relative;
    display: flex;
    align-items: center;
    min-width: 0;
    height: 100%;
    box-sizing: border-box;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }
  .tab-strip::-webkit-scrollbar {
    display: none;
  }
  .tab-strip.overflowing {
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 16px, #000 calc(100% - 16px), transparent 100%);
    mask-image: linear-gradient(to right, transparent 0, #000 16px, #000 calc(100% - 16px), transparent 100%);
  }

  /* Flat, Notepad-style: inactive tabs are plain text with thin dividers;
     the active one is lifted by a faint fill and underlined in the accent
     (the sliding .indicator). Nothing heavier: they sit on the page's own
     background. */
  .tab {
    position: relative;
    flex: 0 1 auto;
    min-width: 96px;
    max-width: 200px;
    height: 30px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 6px 0 14px;
    box-sizing: border-box;
    border-radius: 8px;
    cursor: pointer;
    color: var(--fg-2);
    font-family: var(--font-sans);
    font-size: 12.5px;
    white-space: nowrap;
    overflow: hidden;
    transition:
      color 0.18s ease,
      background-color 0.18s ease;
  }
  .tab + .tab::before {
    content: '';
    position: absolute;
    left: 0;
    top: 9px;
    bottom: 9px;
    width: 1px;
    background: var(--glass-border);
    opacity: 0.7;
    transition: opacity 0.18s ease;
  }
  .tab.active::before,
  .tab.active + .tab::before,
  .tab:hover::before,
  .tab:hover + .tab::before {
    opacity: 0;
  }
  .tab:hover {
    color: var(--fg-1);
    background: var(--glass-fill);
  }
  .tab.active {
    color: var(--fg-0);
    background: var(--glass-fill);
  }
  .tab:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* A tab's colour: a dot before its name (the sidebar colours its badge). */
  .tab-color {
    flex: 0 0 auto;
    order: -1;
    width: 7px;
    height: 7px;
    margin-left: -6px;
    border-radius: 50%;
  }

  /* Where a dragged tab would land. */
  .tab.drop-before::after,
  .tab.drop-after::after {
    content: '';
    position: absolute;
    top: 3px;
    bottom: 3px;
    width: 2px;
    border-radius: 1px;
    background: var(--accent);
    z-index: 2;
  }
  /* Inside the tab's own box: .tab clips what sticks out. */
  .tab.drop-before::after { left: 0; }
  .tab.drop-after::after { right: 0; }
  /* The sidebar's drop line is horizontal. */
  .side-tab.drop-before::after,
  .side-tab.drop-after::after {
    left: 4px;
    right: 4px;
    top: auto;
    bottom: auto;
    width: auto;
    height: 2px;
  }
  .side-tab.drop-before::after { top: -1px; }
  .side-tab.drop-after::after { bottom: -1px; }

  .tab-initial.colored {
    border-color: var(--tab-color);
    color: var(--tab-color);
  }
  /* The active row's accent is over it otherwise. */
  .side-tab.active .tab-initial.colored {
    color: var(--tab-color);
    box-shadow: inset 0 0 0 1px var(--tab-color);
  }

  .close {
    flex: 0 0 auto;
    width: 18px;
    height: 18px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: inherit;
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.15s ease, background-color 0.15s ease;
  }
  .tab:hover .close,
  .tab.active .close,
  .close:focus-visible {
    opacity: 0.75;
  }
  .close:hover {
    opacity: 1;
    background: var(--glass-border);
  }

  /* A short accent line under the active tab's name; slides between tabs.
     (Positioned over the whole tab, inset so it's shorter than the tab.) */
  .indicator {
    position: absolute;
    left: 0;
    bottom: 2px;
    height: 2px;
    border-radius: 2px;
    clip-path: inset(0 14px);
    background: var(--accent);
    opacity: 0;
    pointer-events: none;
    transition:
      transform 200ms cubic-bezier(0.34, 1.56, 0.64, 1),
      width 200ms cubic-bezier(0.34, 1.56, 0.64, 1),
      opacity 150ms ease;
  }
  .indicator.shown {
    opacity: 1;
  }

  .new-tab {
    flex: 0 0 auto;
    align-self: center;
    width: 26px;
    height: 26px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--fg-2);
    font-size: 17px;
    line-height: 1;
    cursor: pointer;
    transition: color 0.15s ease, background-color 0.15s ease;
  }
  .new-tab:hover {
    color: var(--fg-0);
    background: var(--glass-fill);
  }

  /* ---- Left sidebar ------------------------------------------------------ */
  /* Down the left edge, below the menu button (which keeps its place and
     look). Collapsed it shows only the initials (52px) and opens over the
     page on hover; pinned it stays open and the page moves over
     (--tab-side-w, tabs-layout.css). No panel of its own: it sits on the
     window's background, and only takes a soft one while it's open over
     the page. Above the floating buttons (z:100-110) it overlaps when
     open, below the hamburger menu (z:130). */
  .tab-sidebar {
    position: fixed;
    top: calc(60px + var(--chrome-inset-top));
    left: 0;
    bottom: 0;
    width: 52px;
    z-index: 115;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    box-sizing: border-box;
    overflow: hidden;
    background: transparent;
    border-radius: 0 12px 12px 0;
    font-family: var(--font-sans);
    transition:
      width 0.22s cubic-bezier(0.4, 0, 0.2, 1),
      background-color 0.22s ease,
      box-shadow 0.22s ease;
  }
  .tab-sidebar.pinned,
  .tab-sidebar:hover,
  .tab-sidebar:has(:focus-visible) {
    width: 200px;
  }
  .tab-sidebar:not(.pinned):hover,
  .tab-sidebar:not(.pinned):has(:focus-visible) {
    background: color-mix(in srgb, var(--bg-1) 94%, transparent);
    box-shadow: 10px 0 28px rgba(0, 0, 0, 0.3);
    /* Hover intent: a pointer passing by on its way to the page doesn't
       fling the sidebar open. */
    transition-delay: 120ms;
  }

  .side-list {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow-x: hidden;
    overflow-y: auto;
    scrollbar-width: none;
  }
  .side-list::-webkit-scrollbar {
    display: none;
  }

  .side-tab,
  .side-row {
    flex: 0 0 auto;
    min-width: 0;
    max-width: none;
    width: 100%;
    height: 32px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 4px 0 7px;
    box-sizing: border-box;
    border-radius: 7px;
    color: var(--fg-1);
    font-family: var(--font-sans);
    font-size: 12.5px;
    white-space: nowrap;
    overflow: hidden;
  }
  .tab-sidebar .tab::before {
    display: none;
  }
  .side-tab:hover {
    color: var(--fg-0);
  }
  .side-tab.active {
    color: var(--fg-0);
    background: var(--glass-fill);
    box-shadow: inset 2px 0 0 var(--accent);
  }

  .tab-initial {
    flex: 0 0 22px;
    height: 22px;
    box-sizing: border-box;
    display: grid;
    place-items: center;
    border-radius: 6px;
    border: 1px solid var(--glass-border);
    background: var(--glass-fill);
    color: var(--fg-1);
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
  }
  .side-tab.active .tab-initial {
    color: var(--accent);
  }

  /* Labels and close buttons only show while the sidebar is open. */
  .tab-sidebar .label,
  .tab-sidebar .close {
    transition: opacity 0.15s ease;
  }
  .tab-sidebar:not(.pinned):not(:hover):not(:has(:focus-visible)) .label,
  .tab-sidebar:not(.pinned):not(:hover):not(:has(:focus-visible)) .close {
    opacity: 0;
  }

  .side-row {
    border: 0;
    background: transparent;
    color: var(--fg-2);
    text-align: left;
    cursor: pointer;
    transition: color 0.15s ease, background-color 0.15s ease;
  }
  .side-row:hover {
    color: var(--fg-0);
    background: var(--glass-fill);
  }
  .side-row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .side-new .tab-initial {
    font-size: 14px;
    font-weight: 400;
    color: var(--fg-2);
  }

  .pin-toggle {
    margin-top: auto;
  }

  /* ---- Vault files (in the sidebar) ------------------------------------- */
  .vault-files {
    display: flex;
    flex-direction: column;
    min-height: 0;
    max-height: 45%;
    gap: 2px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--glass-border);
  }
  .vault-head {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 4px 2px 7px;
    color: var(--fg-2);
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .vault-head .label { flex: 1 1 auto; }
  .mini {
    flex: 0 0 auto;
    width: 20px;
    height: 20px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--fg-2);
    font-size: 12px;
    cursor: pointer;
  }
  .mini:hover { background: var(--glass-fill); color: var(--fg-0); }
  .tree {
    display: flex;
    flex-direction: column;
    gap: 1px;
    overflow-y: auto;
    scrollbar-width: none;
  }
  .tree::-webkit-scrollbar { display: none; }
  .tree-row {
    height: 24px;
    padding-left: calc(6px + var(--depth, 0) * 11px);
    font-size: 12px;
  }
  .tree-row.active { color: var(--fg-0); background: var(--glass-fill); }
  .tree-twisty {
    flex: 0 0 10px;
    color: var(--fg-2);
    font-size: 9px;
    line-height: 1;
  }
  .tree-more {
    margin: 4px 8px;
    color: var(--fg-2);
    font-family: var(--font-sans);
    font-size: 10.5px;
  }
  /* The rail's hint when it is collapsed: a folder mark, and nothing to click. */
  .vault-glyph {
    display: none;
    color: var(--fg-2);
    font-size: 12px;
    line-height: 1;
  }
  .tab-sidebar:not(.pinned):not(:hover):not(:has(:focus-visible)) .vault-glyph {
    display: inline;
  }
  .tab-sidebar:not(.pinned):not(:hover):not(:has(:focus-visible)) .tree-row,
  .tab-sidebar:not(.pinned):not(:hover):not(:has(:focus-visible)) .mini {
    visibility: hidden;
    pointer-events: none;
  }
  .pin-icon {
    flex: 0 0 22px;
    height: 22px;
    display: grid;
    place-items: center;
  }
  .pin-icon svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  @media (prefers-reduced-motion: reduce) {
    .indicator,
    .tab,
    .tab::before,
    .close,
    .new-tab,
    .tab-sidebar,
    .tab-sidebar .label,
    .side-row {
      transition: none;
    }
  }
</style>
