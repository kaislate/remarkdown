<script lang="ts">
  // Go to… (Ctrl+G): a small box at the top of the page. Type a line
  // (`133`), some lines (`133-140`) or a few letters of a heading, press
  // Enter, and the page glides there and marks it (lib/place.ts). For
  // following a reference someone else gave — "see lines 133–140" — without
  // the page ever showing line numbers.
  import { get } from 'svelte/store';
  import { tick } from 'svelte';
  import { goToOpen } from '../stores/go-to';
  import { currentViewerRoot } from '../stores/annots';
  import { editMode } from '../stores/edit-mode';
  import { parseLines, matchingHeadings, goToPlace, goToBlocks } from '../lib/place';

  let value = $state('');
  let active = $state(0);
  let notFound = $state(false);
  let inputEl = $state<HTMLInputElement | null>(null);

  const lines = $derived(parseLines(value));
  const matches = $derived.by(() => {
    const root = $currentViewerRoot;
    return lines || !root ? [] : matchingHeadings(root, value);
  });

  // Never over the editor: its page isn't the one lines are counted on.
  $effect(() => {
    if ($goToOpen && $editMode) goToOpen.set(false);
  });

  $effect(() => {
    if (!$goToOpen) return;
    value = '';
    active = 0;
    notFound = false;
    void tick().then(() => inputEl?.focus());
  });

  function close() {
    goToOpen.set(false);
  }

  function go() {
    const root = get(currentViewerRoot);
    if (!root) return close();
    const ok = lines
      ? goToPlace(root, { kind: 'lines', start: lines.start, end: lines.end })
      : goToBlocks(matches[active] ? [matches[active]] : []);
    if (ok) close();
    else notFound = true;
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go();
    } else if (e.key === 'ArrowDown' && matches.length) {
      e.preventDefault();
      active = (active + 1) % matches.length;
    } else if (e.key === 'ArrowUp' && matches.length) {
      e.preventDefault();
      active = (active - 1 + matches.length) % matches.length;
    }
  }

  function onInput(e: Event) {
    value = (e.target as HTMLInputElement).value;
    active = 0;
    notFound = false;
  }
</script>

{#if $goToOpen && !$editMode}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="goto-backdrop" onclick={close}></div>
  <div class="goto glass" role="dialog" aria-label="Go to">
    <input
      bind:this={inputEl}
      type="text"
      aria-label="Go to a line or heading"
      aria-controls="goto-matches"
      placeholder="A line (12), lines (12-20) or a heading"
      autocomplete="off"
      spellcheck="false"
      {value}
      oninput={onInput}
      onkeydown={onKeydown}
    />
    {#if notFound}
      <p class="goto-note" role="status">No line or heading like that in this document.</p>
    {:else if matches.length}
      <ul id="goto-matches" role="listbox" aria-label="Headings">
        {#each matches as h, i (i)}
          <li
            role="option"
            aria-selected={i === active}
            class:active={i === active}
            onmousedown={(e) => { e.preventDefault(); active = i; go(); }}
          >{h.textContent}</li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  .goto-backdrop {
    position: fixed;
    inset: 0;
    z-index: 119;
  }
  .goto {
    position: fixed;
    top: calc(56px + var(--chrome-inset-top, 0px));
    left: 50%;
    transform: translateX(-50%);
    z-index: 120;
    width: min(420px, calc(100vw - 32px));
    padding: 8px;
    animation: gotoIn 0.16s ease-out;
  }
  @keyframes gotoIn {
    from { opacity: 0; transform: translate(-50%, -6px); }
    to   { opacity: 1; transform: translate(-50%, 0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .goto { animation: none; }
  }
  input {
    width: 100%;
    box-sizing: border-box;
    padding: 8px 10px;
    border: 1px solid var(--glass-border);
    border-radius: 8px;
    background: transparent;
    color: var(--fg-1);
    font: inherit;
    font-family: var(--font-sans);
    font-size: 14px;
    outline: none;
  }
  input:focus {
    border-color: var(--accent-soft);
  }
  ul {
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
  }
  li {
    padding: 6px 10px;
    border-radius: 6px;
    font-family: var(--font-sans);
    font-size: 13px;
    color: var(--fg-1);
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  li.active,
  li:hover {
    background: rgba(139, 127, 255, 0.12);
    color: var(--accent);
  }
  .goto-note {
    margin: 8px 4px 2px;
    font-family: var(--font-sans);
    font-size: 12px;
    color: var(--fg-2);
  }
</style>
