<script lang="ts">
  // Find in document (Ctrl+F / Cmd+F): every match is painted with the CSS
  // Custom Highlight API and stepped through with Enter / Shift+Enter.
  // Works on the article and in the editor (whichever is showing).
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { doc } from '../stores/doc';
  import { currentViewerRoot } from '../stores/annots';
  import { currentEditorRoot } from '../stores/viewport';
  import { findRanges } from '../lib/find-in-page';
  import { findOpen } from '../stores/find';
  import { activeModal } from '../stores/modals';

  let query = $state('');
  let matches = $state<Range[]>([]);
  let current = $state(0);
  let input = $state<HTMLInputElement | null>(null);

  const searchRoot = (): Node | null => get(currentEditorRoot) ?? get(currentViewerRoot);

  function paint(): void {
    if (typeof CSS === 'undefined' || !CSS.highlights) return;
    CSS.highlights.set('rmd-find', new Highlight(...matches));
    const one = matches[current];
    if (one) CSS.highlights.set('rmd-find-current', new Highlight(one));
    else CSS.highlights.delete('rmd-find-current');
  }

  function search(): void {
    const root = searchRoot();
    matches = root && query ? findRanges(root, query) : [];
    current = 0;
    paint();
    if (matches.length) reveal();
  }

  // Brings the current match into view (the page has its own scroller).
  function reveal(): void {
    const range = matches[current];
    if (!range) return;
    const rect = range.getBoundingClientRect();
    const scroll = document.querySelector<HTMLElement>('.scroll');
    if (!scroll) {
      range.startContainer.parentElement?.scrollIntoView({ block: 'center' });
      return;
    }
    const sr = scroll.getBoundingClientRect();
    if (rect.top < sr.top + 60 || rect.bottom > sr.bottom - 60) {
      scroll.scrollTop += rect.top - sr.top - sr.height / 3;
    }
  }

  function step(delta: number): void {
    if (!matches.length) return;
    current = (current + delta + matches.length) % matches.length;
    paint();
    reveal();
  }

  function close(): void {
    findOpen.set(false);
    query = '';
    matches = [];
    current = 0;
    if (typeof CSS !== 'undefined' && CSS.highlights) {
      CSS.highlights.delete('rmd-find');
      CSS.highlights.delete('rmd-find-current');
    }
  }

  function onKeydown(e: KeyboardEvent): void {
    // A palette over the page owns the keyboard while it is open.
    const inPalette = (e.target as HTMLElement | null)?.closest?.('.palette') != null;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
      if (inPalette || get(activeModal)) return;
      e.preventDefault();
      findOpen.set(true);
      void Promise.resolve().then(() => {
        input?.focus();
        input?.select();
      });
      return;
    }
    if (!$findOpen || inPalette) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    }
  }

  onMount(() => {
    // A new document: what was found belongs to the old page.
    let lastPath = get(doc)?.path ?? '';
    const unsub = doc.subscribe((d) => {
      const path = d?.path ?? '';
      if (path === lastPath) return;
      lastPath = path;
      if (get(findOpen)) close();
    });
    return unsub;
  });
</script>

<svelte:window onkeydown={onKeydown} />

{#if $findOpen}
  <div class="findbar glass" role="dialog" aria-label="Find in document">
    <input
      bind:this={input}
      bind:value={query}
      oninput={search}
      placeholder="Find in document"
      aria-label="Find in document"
      spellcheck="false"
    />
    <span class="count" aria-live="polite">{matches.length ? `${current + 1} of ${matches.length}` : 'none'}</span>
    <button onclick={() => step(-1)} aria-label="Previous match" title="Previous (Shift+Enter)">&#x2191;</button>
    <button onclick={() => step(1)} aria-label="Next match" title="Next (Enter)">&#x2193;</button>
    <button onclick={close} aria-label="Close find" title="Close (Esc)">&#x00D7;</button>
  </div>
{/if}

<style>
  /* Above the page and the reader chrome, below the menus. */
  .findbar {
    position: fixed;
    top: 44px;
    right: 16px;
    z-index: 145;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 5px 6px 5px 10px;
    border-radius: 10px;
    font-family: var(--font-sans);
  }
  input {
    width: 180px;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--fg-0);
    font-family: inherit;
    font-size: 13px;
  }
  input::placeholder { color: var(--fg-2); }
  .count {
    min-width: 52px;
    text-align: right;
    font-size: 11px;
    color: var(--fg-2);
    font-variant-numeric: tabular-nums;
  }
  button {
    width: 22px;
    height: 22px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--fg-1);
    font-size: 13px;
    line-height: 1;
    cursor: pointer;
  }
  button:hover { background: var(--glass-fill); color: var(--fg-0); }
</style>
