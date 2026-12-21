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

  // Numbers this far outside the visible part are drawn too, so scrolling
  // doesn't show them popping in.
  const BAND_MARGIN = 600;

  let anchor = $state<HTMLElement | null>(null);
  let lines = $state<ShownLine[]>([]);
  // Every stamped block's row, measured once per layout change, from the
  // column's own top: they scroll with it, so a scroll only re-picks which
  // of them to draw.
  let rows: PlacedLine[] = [];
  let pendingMeasure = false;
  let pendingPick = false;
  let scroller: HTMLElement | null = null;
  let resize: ResizeObserver | null = null;
  let mutations: MutationObserver | null = null;

  function measure() {
    pendingMeasure = false;
    if (!anchor) return;
    const origin = anchor.getBoundingClientRect().top;
    // One row per line: a block and the first thing inside it start on the
    // same line; the inner one (later in page order) is where the words are.
    const byLine = new Map<number, number>();
    for (const el of root.querySelectorAll<HTMLElement>('[data-src]')) {
      const src = parseSrc(el);
      if (!src) continue;
      const r = el.getBoundingClientRect();
      // Hidden (a folded callout's body): no row to sit beside.
      if (r.height === 0 && r.width === 0) continue;
      byLine.set(src[0], r.top - origin + Math.min(r.height, FIRST_ROW_PX) / 2);
    }
    rows = [...byLine].map(([line, y]) => ({ line, y }));
    rows.sort((a, b) => a.y - b.y || a.line - b.line);
    pick();
  }

  // The rows near the visible part of the page.
  function pick() {
    pendingPick = false;
    if (!anchor) return;
    const origin = anchor.getBoundingClientRect().top;
    const view = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const top = view.top - origin - BAND_MARGIN;
    const bottom = view.bottom - origin + BAND_MARGIN;
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].y < top) lo = mid + 1;
      else hi = mid;
    }
    let end = lo;
    while (end < rows.length && rows[end].y <= bottom) end++;
    lines = shownLines(rows.slice(lo, end), null, 'always');
  }

  function later(run: () => void) {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  }

  function refresh() {
    if (pendingMeasure) return;
    pendingMeasure = true;
    later(measure);
  }

  function onScroll() {
    if (pendingPick) return;
    pendingPick = true;
    later(pick);
  }

  onMount(() => {
    scroller = root.closest<HTMLElement>('.scroll');
    measure();
    if (typeof ResizeObserver === 'function') {
      resize = new ResizeObserver(refresh);
      resize.observe(root);
    }
    mutations = new MutationObserver(refresh);
    mutations.observe(root, { childList: true, subtree: true });
    window.addEventListener('resize', refresh);
    scroller?.addEventListener('scroll', onScroll, { passive: true });
  });

  onDestroy(() => {
    resize?.disconnect();
    mutations?.disconnect();
    window.removeEventListener('resize', refresh);
    scroller?.removeEventListener('scroll', onScroll);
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
