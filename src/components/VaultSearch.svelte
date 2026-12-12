<script lang="ts">
  // Searching the vault (Ctrl+Shift+F): every line that matches, one entry
  // each, and the vault's tags when nothing is typed (click one to search
  // it). `path:` narrows the results to files whose path contains it, and
  // `ann:` searches the annotations (the marked text and the notes) instead
  // of the documents' text.
  import { get } from 'svelte/store';
  import { vaultFiles, vaultRoot, vaultSearchOpen, vaultTagList, chooseVault, switcherOpen } from '../stores/vault';
  import { activeModal } from '../stores/modals';
  import { findOpen } from '../stores/find';
  import { searchAnnotations, searchVault, type AnnotationMatch, type VaultMatch } from '../lib/tauri-api';
  import { openPaths } from '../lib/open-files';

  let query = $state('');
  let results = $state<VaultMatch[]>([]);
  let annResults = $state<AnnotationMatch[]>([]);
  let index = $state(0);
  let input = $state<HTMLInputElement | null>(null);
  let seq = 0;

  const pathFilter = $derived(/(?:^|\s)path:(\S+)/i.exec(query)?.[1]?.toLowerCase() ?? '');
  // "ann:" first: the rest is the query (path: still applies to the results).
  const annMode = $derived(/^\s*ann:/i.test(query));
  const text = $derived(
    query
      .replace(/^\s*ann:/i, '')
      .replace(/(?:^|\s)path:\S+/gi, ' ')
      .trim(),
  );
  // A path: with nothing else lists the files it names (from the vault's
  // already-loaded list) rather than searching for an empty text.
  const shown = $derived.by((): VaultMatch[] => {
    if (text) return results;
    if (!pathFilter) return [];
    return $vaultFiles
      .filter((f) => f.rel.toLowerCase().includes(pathFilter))
      .slice(0, 200)
      .map((f) => ({ path: f.path, rel: f.rel, line: 1, text: '' }));
  });
  const annShown = $derived(
    pathFilter ? annResults.filter((a) => a.rel.toLowerCase().includes(pathFilter)) : annResults,
  );
  const count = $derived(annMode ? annShown.length : shown.length);

  $effect(() => {
    if (!$vaultSearchOpen) return;
    query = '';
    results = [];
    annResults = [];
    index = 0;
    void Promise.resolve().then(() => input?.focus());
  });

  // Debounced: the search reads every file of the vault (the backend stops
  // an older text search when a newer arrives).
  $effect(() => {
    const root = $vaultRoot;
    const wanted = text;
    const annotations = annMode;
    if (!$vaultSearchOpen) return;
    if (!root || !wanted) {
      results = [];
      annResults = [];
      return;
    }
    const mine = ++seq;
    // Nothing stale stays on screen while the new search runs.
    annResults = [];
    results = [];
    const timer = setTimeout(async () => {
      try {
        if (annotations) {
          const found = await searchAnnotations(root, wanted);
          if (mine === seq) {
            annResults = found;
            index = 0;
          }
        } else {
          const found = await searchVault(root, wanted, pathFilter || undefined);
          if (mine === seq) {
            results = found;
            index = 0;
          }
        }
      } catch {
        if (mine === seq) {
          results = [];
          annResults = [];
        }
      }
    }, 150);
    return () => clearTimeout(timer);
  });

  // Keeps the stepped-through row in view.
  let listEl = $state<HTMLUListElement | null>(null);
  $effect(() => {
    void index;
    void count;
    listEl?.querySelector('li.on')?.scrollIntoView?.({ block: 'nearest' });
  });

  $effect(() => {
    if (index >= count) index = Math.max(0, count - 1);
  });

  function close(): void {
    vaultSearchOpen.set(false);
  }

  function open(m: VaultMatch): void {
    close();
    void openPaths([m.path], { places: new Map([[m.path, { kind: 'lines', start: m.line, end: m.line }]]) });
  }

  function openAnnotation(a: AnnotationMatch): void {
    close();
    const line = a.lines?.[0] ?? 1;
    void openPaths([a.document], { places: new Map([[a.document, { kind: 'lines', start: line, end: a.lines?.[1] ?? line }]]) });
  }

  function onkeydown(e: KeyboardEvent): void {
    if (e.key === 'Tab') {
      // The overlay is the whole focus: Tab doesn't wander into the page.
      e.preventDefault();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      index = count ? (index + 1) % count : 0;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      index = count ? (index - 1 + count) % count : 0;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (annMode) {
        const hit = annShown[index];
        if (hit) openAnnotation(hit);
      } else {
        const hit = shown[index];
        if (hit) open(hit);
      }
    }
  }

  async function onWindowKeydown(e: KeyboardEvent): Promise<void> {
    if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f') return;
    e.preventDefault();
    // A dialog owns the keyboard; one palette at a time.
    if (get(activeModal)) return;
    if (!get(vaultRoot) && !(await chooseVault())) return;
    switcherOpen.set(false);
    findOpen.set(false);
    vaultSearchOpen.update((v) => !v);
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#if $vaultSearchOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="palette-scrim" role="presentation" onclick={close}>
    <div class="palette" role="dialog" aria-modal="true" tabindex="-1" aria-label="Search the vault" onclick={(e) => e.stopPropagation()}>
      <input
        bind:this={input}
        bind:value={query}
        onkeydown={onkeydown}
        placeholder="Search every note… (ann: notes, path: a folder)"
        aria-label="Search every note"
        spellcheck="false"
      />
      {#if annMode}
        {#if annShown.length === 0}
          <div class="empty">{text ? `No annotation matches “${text}”.` : 'Type a word to look for in your notes and marks.'}</div>
        {:else}
          <ul bind:this={listEl}>
            {#each annShown as a, i (`${a.document}:${a.id}:${i}`)}
              <li class:on={i === index}>
                <button onclick={() => openAnnotation(a)} onmouseenter={() => (index = i)}>
                  <span class="name">{a.body || a.text || '(empty)'}</span>
                  <span class="detail">{a.kind} · {a.rel}{a.lines ? `:${a.lines[0]}` : ''}</span>
                </button>
              </li>
            {/each}
          </ul>
          <div class="hint">{count} {count === 1 ? 'annotation' : 'annotations'} · Enter opens · Esc closes</div>
        {/if}
      {:else if !text}
        {#if $vaultTagList.length}
          <div class="tags">
            {#each $vaultTagList as t (t.tag)}
              <button onclick={() => (query = `#${t.tag}`)}>#{t.tag}<span class="n">{t.count}</span></button>
            {/each}
          </div>
          <div class="hint">Type to search · click a tag to search it · ann: searches your notes</div>
        {:else}
          <div class="empty">Type something to search {$vaultRoot ?? 'the vault'}.</div>
        {/if}
      {:else if shown.length === 0}
        <div class="empty">Nothing matches “{text}”.</div>
      {:else}
        <ul bind:this={listEl}>
          {#each shown as m, i (m.path + ':' + m.line)}
            <li class:on={i === index}>
              <button onclick={() => open(m)} onmouseenter={() => (index = i)}>
                <span class="name">{m.text || '(blank line)'}</span>
                <span class="detail">{m.rel}:{m.line}</span>
              </button>
            </li>
          {/each}
        </ul>
        <div class="hint">{shown.length} {shown.length === 1 ? 'line' : 'lines'} · Enter opens · Esc closes</div>
      {/if}
    </div>
  </div>
{/if}
