<script lang="ts">
  // The quick switcher (Ctrl+O): type part of a name, Enter opens it.
  // Works over the vault folder (stores/vault.ts); with none yet it offers
  // to pick one, or to open a single file as before.
  import { get } from 'svelte/store';
  import { switcherOpen, vaultFiles, vaultRoot, vaultSearchOpen, chooseVault } from '../stores/vault';
  import { openPaths, openViaDialog } from '../lib/open-files';
  import { fuzzy } from '../lib/fuzzy';
  import type { VaultFile } from '../lib/tauri-api';
  import { activeModal } from '../stores/modals';
  import { findOpen } from '../stores/find';

  let query = $state('');
  let index = $state(0);
  let input = $state<HTMLInputElement | null>(null);

  const results = $derived.by((): VaultFile[] =>
    $vaultFiles
      // Aliases count as names too: [[My Alias]] finds the note.
      .map((file) => ({ file, match: fuzzy(query, `${file.rel} ${file.aliases.join(' ')}`) }))
      .filter((x) => x.match !== null)
      .sort((a, b) => b.match!.score - a.match!.score || a.file.rel.localeCompare(b.file.rel))
      .slice(0, 60)
      .map((x) => x.file),
  );

  $effect(() => {
    if (!$switcherOpen) return;
    query = '';
    index = 0;
    void Promise.resolve().then(() => input?.focus());
  });

  $effect(() => {
    if (index >= results.length) index = Math.max(0, results.length - 1);
  });

  function close(): void {
    switcherOpen.set(false);
  }

  function open(file: VaultFile): void {
    close();
    void openPaths([file.path]);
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
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      index = results.length ? (index + 1) % results.length : 0;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      index = results.length ? (index - 1 + results.length) % results.length : 0;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const file = results[index];
      if (file) open(file);
    }
  }

  async function onWindowKeydown(e: KeyboardEvent): Promise<void> {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'o') return;
    e.preventDefault();
    // A dialog owns the keyboard; one palette at a time.
    if (get(activeModal)) return;
    if (!get(vaultRoot) && !(await chooseVault())) return;
    vaultSearchOpen.set(false);
    findOpen.set(false);
    switcherOpen.update((v) => !v);
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#if $switcherOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="palette-scrim" role="presentation" onclick={close}>
    <div class="palette" role="dialog" aria-modal="true" tabindex="-1" aria-label="Quick switcher" onclick={(e) => e.stopPropagation()}>
      <input
        bind:this={input}
        bind:value={query}
        onkeydown={onkeydown}
        placeholder="Go to a note…"
        aria-label="Go to a note"
        spellcheck="false"
      />
      {#if $vaultFiles.length === 0}
        <div class="empty">
          No notes yet: <button class="link" onclick={async () => { if (await chooseVault()) query = ''; }}>open a folder…</button>
          or <button class="link" onclick={() => { close(); void openViaDialog(); }}>open a file…</button>
        </div>
      {:else if results.length === 0}
        <div class="empty">Nothing matches “{query}”.</div>
      {:else}
        <ul bind:this={listEl}>
          {#each results as file, i (file.path)}
            <li class:on={i === index}>
              <button onclick={() => open(file)} onmouseenter={() => (index = i)}>
                <span class="name">{file.name}</span>
                <span class="detail">{file.rel}</span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
      <div class="hint">Enter opens · Esc closes · {$vaultRoot ?? 'no folder opened'}</div>
    </div>
  </div>
{/if}
