<script lang="ts">
  // The command palette (Ctrl+P): everything the app can do, by name.
  // Commands are plain entries; the ones that open another overlay set its
  // store (stores/vault.ts, stores/find.ts).
  import { openModal } from '../stores/modals';
  import { goToOpen } from '../stores/go-to';
  import { findOpen } from '../stores/find';
  import { increaseZoom, decreaseZoom, resetZoom, toggleMinimap, commandPaletteOpen, historyOpen } from '../stores/ui';
  import { toggleReaderMode } from '../stores/reader-mode';
  import { toggleEditMode } from '../stores/edit-mode';
  import { toggleTabsShown } from '../lib/tab-visibility';
  import { openViaDialog } from '../lib/open-files';
  import { chooseVault, graphOpen, openDailyNote, refreshVault, switcherOpen, vaultFiles, vaultSearchOpen, vaultRoot } from '../stores/vault';
  import { editorInsert } from '../stores/editor-insert';
  import { editMode } from '../stores/edit-mode';
  import { activeSession } from '../stores/sessions';
  import { addToast } from '../stores/toasts';
  import { readDocument } from '../lib/tauri-api';
  import { formatShortcut } from '../lib/shortcuts';
  import { fuzzy } from '../lib/fuzzy';
  import { get } from 'svelte/store';
  import { activeModal } from '../stores/modals';

  interface Command {
    id: string;
    label: string;
    hint?: string;
    run: () => void;
  }

  const commands: Command[] = [
    { id: 'switcher', label: 'Quick switcher', hint: formatShortcut('Ctrl+O'), run: () => switcherOpen.set(true) },
    { id: 'vault-search', label: 'Search the vault', hint: formatShortcut('Ctrl+Shift+F'), run: () => vaultSearchOpen.set(true) },
    { id: 'find', label: 'Find in document', hint: formatShortcut('Ctrl+F'), run: () => findOpen.set(true) },
    { id: 'open', label: 'Open a file…', run: () => void openViaDialog() },
    { id: 'open-package', label: 'Open a package…', run: () => void import('../lib/package').then((m) => m.openPackageViaDialog()) },
    { id: 'new-document', label: 'New document', hint: formatShortcut('Ctrl+N'), run: () => void import('../lib/doc-actions').then((m) => m.newDocument()) },
    { id: 'save', label: 'Save', hint: formatShortcut('Ctrl+S'), run: () => void import('../lib/doc-actions').then((m) => m.saveDocument()) },
    { id: 'save-as', label: 'Save as…', hint: formatShortcut('Ctrl+Shift+S'), run: () => void import('../lib/doc-actions').then((m) => m.saveDocumentAs()) },
    { id: 'history', label: 'Version history', run: () => historyOpen.update((v) => !v) },
    { id: 'export-package', label: 'Export as package…', run: () => void import('../lib/package').then((m) => m.exportCurrentDocument()) },
    { id: 'export-markdown', label: 'Export as Markdown…', run: () => void import('../lib/doc-actions').then((m) => m.exportMarkdownCopy()) },
    { id: 'saving-guide', label: 'How saving works: versions & .remd packages', run: () => openModal({ kind: 'saving-guide' }) },
    { id: 'go-to', label: 'Go to a line or heading…', hint: formatShortcut('Ctrl+G'), run: () => goToOpen.set(true) },
    { id: 'reader', label: 'Toggle reader mode', run: () => toggleReaderMode() },
    { id: 'edit', label: 'Toggle edit mode', hint: formatShortcut('Ctrl+E'), run: () => toggleEditMode() },
    { id: 'tabs', label: 'Show / hide the tabs', hint: formatShortcut('Ctrl+Shift+B'), run: () => toggleTabsShown() },
    { id: 'minimap', label: 'Show / hide the minimap', run: () => toggleMinimap() },
    { id: 'zoom-in', label: 'Zoom in', hint: formatShortcut('Ctrl++'), run: () => increaseZoom() },
    { id: 'zoom-out', label: 'Zoom out', hint: formatShortcut('Ctrl+-'), run: () => decreaseZoom() },
    { id: 'zoom-reset', label: 'Reset the zoom', hint: formatShortcut('Ctrl+0'), run: () => resetZoom() },
    { id: 'vault-open', label: 'Open a folder as the vault…', run: () => void chooseVault() },
    { id: 'vault-refresh', label: 'Refresh the vault', run: () => void refreshVault() },
    { id: 'graph', label: 'Graph view', run: () => { if (!get(activeModal)) graphOpen.set(true); } },
    { id: 'daily', label: "Today's note", run: () => void openDailyNote() },
    { id: 'settings', label: 'Settings', run: () => openModal({ kind: 'settings' }) },
    { id: 'whats-new', label: "What's new", run: () => openModal({ kind: 'whats-new' }) },
    { id: 'update', label: 'Check for updates', run: () => openModal({ kind: 'check-update' }) },
  ];

  // A template is a note under a `templates` folder: its Markdown is inserted
  // at the editor's cursor.
  async function insertTemplate(path: string): Promise<void> {
    if (!get(editMode)) {
      addToast({ kind: 'warning', message: 'Open a document in edit mode to insert a template.' });
      return;
    }
    // The tab as it is now: if the user switches while the file is read, the
    // insert is dropped rather than written into another document.
    const session = get(activeSession).id;
    try {
      const text = (await readDocument(path)).markdown;
      editorInsert.set({ text, session });
    } catch (e) {
      addToast({ kind: 'error', message: `Could not read the template: ${String(e)}` });
    }
  }

  const templates = $derived(
    $vaultFiles.filter((f) => /(^|[\\/])templates?[\\/]/i.test(f.rel)),
  );

  let query = $state('');
  let index = $state(0);
  let input = $state<HTMLInputElement | null>(null);

  const all = $derived<Command[]>([
    ...commands,
    ...templates.map((f) => ({
      id: `template:${f.path}`,
      label: `Insert template: ${f.name}`,
      hint: f.rel,
      run: () => void insertTemplate(f.path),
    })),
  ]);

  const results = $derived.by((): Command[] =>
    all
      .map((c) => ({ c, match: fuzzy(query, c.label) }))
      .filter((x) => x.match !== null)
      .sort((a, b) => b.match!.score - a.match!.score)
      .map((x) => x.c),
  );

  $effect(() => {
    if (!$commandPaletteOpen) return;
    query = '';
    index = 0;
    void Promise.resolve().then(() => input?.focus());
  });

  $effect(() => {
    if (index >= results.length) index = Math.max(0, results.length - 1);
  });

  function run(c: Command): void {
    commandPaletteOpen.set(false);
    c.run();
  }

  // Keeps the stepped-through row in view.
  let listEl = $state<HTMLUListElement | null>(null);
  $effect(() => {
    void index;
    void results;
    listEl?.querySelector('li.on')?.scrollIntoView?.({ block: 'nearest' });
  });

  function onkeydown(e: KeyboardEvent): void {
    if (e.key === 'Tab') {
      // The overlay is the whole focus: Tab doesn't wander into the page.
      e.preventDefault();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      commandPaletteOpen.set(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      index = results.length ? (index + 1) % results.length : 0;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      index = results.length ? (index - 1 + results.length) % results.length : 0;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const c = results[index];
      if (c) run(c);
    }
  }

  function onWindowKeydown(e: KeyboardEvent): void {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'p') return;
    e.preventDefault();
    // A dialog owns the keyboard; one palette at a time.
    if (get(activeModal)) return;
    switcherOpen.set(false);
    vaultSearchOpen.set(false);
    findOpen.set(false);
    commandPaletteOpen.update((v) => !v);
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#if $commandPaletteOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="palette-scrim" role="presentation" onclick={() => commandPaletteOpen.set(false)}>
    <div class="palette" role="dialog" aria-modal="true" tabindex="-1" aria-label="Command palette" onclick={(e) => e.stopPropagation()}>
      <input
        bind:this={input}
        bind:value={query}
        onkeydown={onkeydown}
        placeholder="What do you want to do?"
        aria-label="What do you want to do"
        spellcheck="false"
      />
      {#if results.length === 0}
        <div class="empty">Nothing matches “{query}”.</div>
      {:else}
        <ul bind:this={listEl}>
          {#each results as c, i (c.id)}
            <li class:on={i === index}>
              <button onclick={() => run(c)} onmouseenter={() => (index = i)}>
                <span class="name">{c.label}</span>
                {#if c.hint}<span class="detail">{c.hint}</span>{/if}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
      <div class="hint">Enter runs · Esc closes · vault: {$vaultRoot ?? 'none'}</div>
    </div>
  </div>
{/if}
