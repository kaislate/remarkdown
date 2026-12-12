<script lang="ts">
  // The vault as a graph: notes are dots, [[links]] lines between them. Laid
  // out once when opened with a small force layout (lib/graph-layout.ts),
  // then fixed; the note being read stands out, and a click opens one.
  import { get } from 'svelte/store';
  import { graphOpen, vaultFiles, vaultRoot } from '../stores/vault';
  import { vaultLinks, type VaultFile, type VaultLink } from '../lib/tauri-api';
  import { layoutGraph, type Point } from '../lib/graph-layout';
  import { openPaths } from '../lib/open-files';
  import { doc } from '../stores/doc';
  import { focusTrap } from '../lib/focus-trap';

  // Enough to see a shape; the box holds this many notes.
  const MAX_NODES = 200;
  const W = 1000;
  const H = 700;

  let nodes = $state<VaultFile[]>([]);
  let edges = $state<Array<[number, number]>>([]);
  let pos = $state<Point[]>([]);
  let truncated = $state(false);
  let loading = $state(false);
  // A slow first scan must not land on top of a newer one.
  let generation = 0;

  const here = (n: VaultFile) => n.path === $doc?.path;

  async function load(root: string): Promise<void> {
    const mine = ++generation;
    // Before any await: the list as it is when the graph opens (a refresh
    // may still be running).
    const all = get(vaultFiles);
    loading = true;
    let links: VaultLink[] = [];
    try {
      links = await vaultLinks(root);
    } catch {
      links = [];
    }
    if (mine !== generation) return;
    const linked = new Set<string>();
    for (const l of links) {
      linked.add(l.from);
      linked.add(l.to);
    }
    const current = get(doc)?.path;
    // Connected notes first (and the one being read), then the rest.
    const shown = [
      ...all.filter((f) => linked.has(f.path) || f.path === current),
      ...all.filter((f) => !linked.has(f.path) && f.path !== current),
    ].slice(0, MAX_NODES);
    truncated = all.length > shown.length;
    const index = new Map(shown.map((f, i) => [f.path, i]));
    const pairs: Array<[number, number]> = [];
    for (const l of links) {
      const a = index.get(l.from);
      const b = index.get(l.to);
      if (a !== undefined && b !== undefined) pairs.push([a, b]);
    }
    nodes = shown;
    edges = pairs;
    pos = layoutGraph(shown.length, pairs, { width: W, height: H });
    loading = false;
  }

  $effect(() => {
    if (!$graphOpen) return;
    const root = $vaultRoot;
    if (!root) {
      nodes = [];
      edges = [];
      pos = [];
      return;
    }
    void load(root);
  });

  function openNote(n: VaultFile): void {
    graphOpen.set(false);
    void openPaths([n.path]);
  }

  function onNodeKey(e: KeyboardEvent, n: VaultFile): void {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openNote(n);
    }
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if ($graphOpen && e.key === 'Escape') graphOpen.set(false);
  }}
/>

{#if $graphOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="scrim" role="presentation" onclick={() => graphOpen.set(false)}>
    <div
      class="graph"
      role="dialog"
      aria-modal="true"
      aria-label="Graph of the vault"
      tabindex="-1"
      use:focusTrap
      onclick={(e) => e.stopPropagation()}
    >
      <header>
        <span>
          {nodes.length} {nodes.length === 1 ? 'note' : 'notes'} · {edges.length} links
          {#if $vaultRoot}<span class="where">{$vaultRoot}</span>{/if}
        </span>
        <button aria-label="Close the graph" onclick={() => graphOpen.set(false)}>&#x00D7;</button>
      </header>
      {#if nodes.length === 0}
        <p class="empty">
          {#if loading}Laying it out…{:else}Open a folder as the vault (Ctrl+P) to see the notes and how they link.{/if}
        </p>
      {:else}
        <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Notes and their links">
          {#each edges as [a, b]}
            <line x1={pos[a].x} y1={pos[a].y} x2={pos[b].x} y2={pos[b].y} />
          {/each}
          {#each nodes as n, i (n.path)}
            <g
              class="node"
              class:here={here(n)}
              transform={`translate(${pos[i].x},${pos[i].y})`}
              role="button"
              aria-label={n.name}
              tabindex="0"
              onclick={() => openNote(n)}
              onkeydown={(e) => onNodeKey(e, n)}
            >
              <circle r={here(n) ? 7 : 5} />
              <title>{n.rel}</title>
              {#if nodes.length <= 60}<text y={-10}>{n.name}</text>{/if}
            </g>
          {/each}
        </svg>
        <p class="empty">
          {#if loading}Laying it out…
          {:else}Each dot is a note, each line a [[link]]. Click one to open it.{/if}
          {#if truncated} The first {MAX_NODES} notes are shown.{/if}
        </p>
      {/if}
    </div>
  </div>
{/if}

<style>
  .scrim {
    position: fixed;
    inset: 0;
    /* Above every dialog (the modals go to 320). */
    z-index: 330;
    display: grid;
    place-items: center;
    background: rgba(0, 0, 0, 0.42);
  }
  .graph {
    width: min(1100px, calc(100vw - 40px));
    height: min(780px, calc(100vh - 60px));
    display: flex;
    flex-direction: column;
    border-radius: 12px;
    border: 1px solid var(--glass-border);
    background: color-mix(in srgb, var(--bg-1) 97%, transparent);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
    overflow: hidden;
    font-family: var(--font-sans);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--glass-border);
    color: var(--fg-1);
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
  }
  .where {
    color: var(--fg-2);
    margin-left: 8px;
  }
  header button {
    flex: none;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-2);
    font-size: 16px;
    cursor: pointer;
  }
  header button:hover {
    background: var(--glass-fill);
    color: var(--fg-0);
  }
  svg {
    flex: 1 1 auto;
    width: 100%;
    min-height: 0;
    background:
      radial-gradient(circle at 30% 20%, var(--glow-1), transparent 60%),
      radial-gradient(circle at 70% 80%, var(--glow-2), transparent 60%);
  }
  line {
    stroke: var(--glass-border);
    stroke-width: 1;
  }
  .node {
    cursor: pointer;
    outline: none;
  }
  .node circle {
    fill: var(--bg-2);
    stroke: var(--fg-2);
    stroke-width: 1.2;
    transition: fill 0.12s ease, stroke 0.12s ease;
  }
  .node:hover circle,
  .node:focus-visible circle {
    fill: var(--accent);
    stroke: var(--accent);
  }
  .node.here circle {
    fill: var(--accent);
    stroke: var(--accent);
  }
  .node text {
    fill: var(--fg-1);
    font-family: var(--font-sans);
    font-size: 10px;
    text-anchor: middle;
    pointer-events: none;
  }
  .empty {
    margin: 0;
    padding: 8px 12px 10px;
    color: var(--fg-2);
    font-family: var(--font-sans);
    font-size: 11px;
    border-top: 1px solid var(--glass-border);
  }
</style>
