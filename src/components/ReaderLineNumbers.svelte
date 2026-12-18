<!-- src/components/ReaderLineNumbers.svelte -->
<script lang="ts">
  // Line numbers beside the page in reading mode, when the setting is
  // "Always": each block's first line in the file, from the stamps the
  // renderer puts on it (data-src, source-lines.ts). No caret here, so no
  // number stands out.
  import { onMount, onDestroy } from 'svelte';
  import LineNumbers from './LineNumbers.svelte';
  import { parseSrc } from '../lib/source-lines';
  import { shownLines, type PlacedLine, type ShownLine } from '../lib/line-numbers-layout';

  interface Props {
    root: HTMLElement;
    side: 'left' | 'right';
  }
  let { root, side }: Props = $props();

  // The first row of a block: its number sits at that row's middle.
  const FIRST_ROW_PX = 28;

  let anchor = $state<HTMLElement | null>(null);
  let lines = $state<ShownLine[]>([]);
  let pending = false;
  let resize: ResizeObserver | null = null;
  let mutations: MutationObserver | null = null;

  function measure() {
    pending = false;
    if (!anchor) return;
    const origin = anchor.getBoundingClientRect().top;
    // One row per line: a block and the first thing inside it start on the
    // same line; the inner one (later in page order) is where the words are.
    const rows = new Map<number, number>();
    for (const el of root.querySelectorAll<HTMLElement>('[data-src]')) {
      const src = parseSrc(el);
      if (!src) continue;
      const r = el.getBoundingClientRect();
      // Hidden (a folded callout's body): no row to sit beside.
      if (r.height === 0 && r.width === 0) continue;
      rows.set(src[0], r.top - origin + Math.min(r.height, FIRST_ROW_PX) / 2);
    }
    const placed: PlacedLine[] = [...rows].map(([line, y]) => ({ line, y }));
    placed.sort((a, b) => a.y - b.y || a.line - b.line);
    lines = shownLines(placed, null, 'always');
  }

  function refresh() {
    if (pending) return;
    pending = true;
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(measure);
    else setTimeout(measure, 0);
  }

  onMount(() => {
    measure();
    if (typeof ResizeObserver === 'function') {
      resize = new ResizeObserver(refresh);
      resize.observe(root);
    }
    mutations = new MutationObserver(refresh);
    mutations.observe(root, { childList: true, subtree: true });
    window.addEventListener('resize', refresh);
  });

  onDestroy(() => {
    resize?.disconnect();
    mutations?.disconnect();
    window.removeEventListener('resize', refresh);
  });
</script>

<div class="reader-line-numbers" bind:this={anchor}>
  <LineNumbers {lines} {side} dimmed={false} />
</div>

<style>
  .reader-line-numbers {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
</style>
