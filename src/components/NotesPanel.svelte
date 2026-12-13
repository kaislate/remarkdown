<script lang="ts">
  import { get } from 'svelte/store';
  import { resolvedAnnots, currentViewerRoot, annots, addAnnotation, replaceAll, updateAnnotation } from '../stores/annots';
  import { threadsOf } from '../lib/threads';
  import { ulid } from 'ulid';
  import { viewerScroll } from '../stores/viewport';
  import { doc } from '../stores/doc';
  import { settings } from '../stores/settings';
  import { contextFor as buildContext } from '../lib/note-context';
  import type { Note } from '../lib/schema';
  import { checkPathsExist, openFileDialog, readDocument, searchVault, writeDocument } from '../lib/tauri-api';
  import { vaultRoot } from '../stores/vault';
  import { openPaths } from '../lib/open-files';
  import { buildReviewMarkdown, mergeReview, parseReviewMarkdown, reviewPathFor } from '../lib/review-export';
  import { withinLoadLimits } from '../lib/sidecar';
  import { addToast } from '../stores/toasts';

  import { notesOpen } from '../stores/ui';
  let open = $state(false);
  // Read by the tutorial (stores/ui.ts).
  $effect(() => {
    notesOpen.set(open);
    return () => notesOpen.set(false);
  });

  function contextFor(range: Range): string {
    return buildContext(range, $currentViewerRoot, {
      sentences: $settings.remarkContextSentences,
      stopAtParagraph: $settings.remarkContextStopAtParagraph,
      stopAtListItem: $settings.remarkContextStopAtListItem,
    });
  }

  // Resolved notes only — orphaned notes live in their own panel and
  // can't be jumped-to anyway. Grouped into threads (a reply is a note with
  // replyTo), a reply listed under what it answers. Their contexts are only
  // shown while the panel is open (closed, just the count), so only worked
  // out then.
  interface Row {
    note: Note;
    range: Range;
    context: string;
    reply: boolean;
  }
  const rows = $derived.by((): Row[] => {
    const all = $resolvedAnnots
      .filter((r) => r.annotation.type === 'note')
      .map((r) => ({ note: r.annotation as Note, range: r.range }));
    const byId = new Map(all.map((x) => [x.note.id, x]));
    const out: Row[] = [];
    for (const thread of threadsOf(all.map((x) => x.note))) {
      const root = byId.get(thread.root.id);
      if (root) out.push({ ...root, context: open ? contextFor(root.range) : '', reply: false });
      for (const reply of thread.replies) {
        const at = byId.get(reply.id);
        if (at) out.push({ ...at, context: '', reply: true });
      }
    }
    return out;
  });
  const count = $derived(rows.length);

  // Answering a note: a new note with the same anchor, replyTo the one it
  // answers.
  let replyingTo = $state<string | null>(null);
  let replyText = $state('');

  function startReply(id: string): void {
    replyingTo = id;
    replyText = '';
  }

  function sendReply(parent: Note): void {
    const body = replyText.trim();
    if (!body) return;
    const now = new Date().toISOString();
    addAnnotation({
      id: ulid(),
      type: 'note',
      anchor: { ...parent.anchor },
      body,
      replyTo: parent.id,
      status: 'open',
      createdAt: now,
      updatedAt: now,
    } as Note);
    replyingTo = null;
    replyText = '';
  }

  // Backlinks: other notes of the vault that link here with [[this note]].
  // Looked for when the panel opens (it reads every file, so not before).
  interface Backlink {
    path: string;
    rel: string;
    line: number;
    text: string;
  }
  let backlinks = $state<Backlink[]>([]);
  let backlinksBusy = $state(false);

  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  async function loadBacklinks(): Promise<void> {
    const d = $doc;
    const root = $vaultRoot;
    if (!d || !root) {
      backlinks = [];
      return;
    }
    const name = (d.path.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '');
    if (!name) return;
    const wanted = d.path;
    backlinksBusy = true;
    try {
      const hits = await searchVault(root, `[[${name}`);
      // Another document was shown meanwhile: these are not its links.
      if (get(doc)?.path !== wanted) return;
      // A substring search over-matches ([[Notes]] for [[Note]]): the line
      // must really name this note (optionally with a folder, a label or a
      // section).
      const re = new RegExp(`\\[\\[(?:[^\\]\\n]*[\\\\/])?${escapeRe(name)}(?:\\]\\]|\\||#)`, 'i');
      backlinks = hits
        .filter((h) => h.path !== d.path && re.test(h.text))
        .slice(0, 30)
        .map(({ path, rel, line, text }) => ({ path, rel, line, text }));
    } catch {
      backlinks = [];
    } finally {
      backlinksBusy = false;
    }
  }

  function openBacklink(b: Backlink): void {
    open = false;
    void openPaths([b.path], { places: new Map([[b.path, { kind: 'lines', start: b.line, end: b.line }]]) });
  }

  function jumpTo(range: Range) {
    const scrollEl = $viewerScroll;
    if (!scrollEl) return;
    let rangeRect: DOMRect;
    try {
      rangeRect = range.getBoundingClientRect();
    } catch {
      return;
    }
    const scrollRect = scrollEl.getBoundingClientRect();
    // Aim to land the highlighted text ~25% down the viewport rather
    // than pinned to the top edge — easier to read from when the eye
    // arrives there.
    const margin = scrollRect.height * 0.25;
    const target = scrollEl.scrollTop + rangeRect.top - scrollRect.top - margin;
    scrollEl.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    open = false;
  }

  function onKeydown(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === 'Escape') open = false;
  }

  function onDocClick(e: MouseEvent) {
    if (!open) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('.notes-pill-wrap, .notes-popup-wrap')) return;
    open = false;
  }

  $effect(() => {
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  });

  function excerpt(text: string, n = 60): string {
    const s = text.replace(/\s+/g, ' ').trim();
    return s.length <= n ? s : s.slice(0, n).trimEnd() + '…';
  }

  // The whole sidecar as a review file beside the document, which an
  // assistant (or a colleague) can read, and Import can read back.
  async function exportReview(): Promise<void> {
    const d = $doc;
    if (!d) return;
    const path = reviewPathFor(d.path);
    // An existing review may have been edited since (by a person, or an
    // assistant): only replace the version just read.
    let existing: string | null = null;
    try {
      // Only "not there" means absent: a review file that exists but can't
      // be read must not be overwritten either.
      if ((await checkPathsExist([path]))[0]) existing = (await readDocument(path)).sha256;
    } catch (e) {
      addToast({ kind: 'error', message: `Could not read the existing review: ${String(e)}` });
      return;
    }
    try {
      await writeDocument(path, buildReviewMarkdown(d.path, get(annots)), existing);
      addToast({ kind: 'info', message: `Review written to ${path.split(/[\\/]/).pop()}` });
    } catch (e) {
      if (e && typeof e === 'object' && 'Conflict' in e) {
        addToast({ kind: 'warning', message: 'The review file changed since it was read. Import or rename it, then export again.' });
      } else {
        addToast({ kind: 'error', message: `Could not write the review: ${String(e)}` });
      }
    }
  }

  async function importReview(): Promise<void> {
    try {
      const path = await openFileDialog();
      if (!path) return;
      const file = await readDocument(path);
      const parsed = parseReviewMarkdown(file.markdown);
      if (!parsed.ok) {
        addToast({ kind: 'warning', message: `Could not import: ${parsed.reason}` });
        return;
      }
      const name = $doc?.path.split(/[\\/]/).pop() ?? '';
      if (parsed.document && name && parsed.document.toLowerCase() !== name.toLowerCase()) {
        addToast({ kind: 'warning', message: `That review is for ${parsed.document}, not ${name}. Open that document and import it there.` });
        return;
      }
      const merged = mergeReview(get(annots), parsed.annotations);
      // The sidecar would be refused whole on the next load past the limits.
      if (!withinLoadLimits(merged)) {
        addToast({ kind: 'warning', message: 'That would be more annotations, or drawing, than remarkdown can hold.' });
        return;
      }
      replaceAll(merged);
      addToast({ kind: 'info', message: `Imported ${parsed.annotations.length} annotations.` });
    } catch (e) {
      addToast({ kind: 'error', message: `Could not import the review: ${String(e)}` });
    }
  }

  function toggleStatus(note: Note): void {
    updateAnnotation(note.id, (a) => ({ ...a, status: a.status === 'resolved' ? 'open' : 'resolved' }) as typeof a);
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if $doc !== null}
  <div class="notes-pill-wrap">
    <button
      class="pill glass glass-pill"
      aria-label={open
        ? 'Close re.marks panel'
        : `Open re.marks panel (${count} ${count === 1 ? 'note' : 'notes'})`}
      aria-expanded={open}
      title={`re.marks (${count})`}
      onclick={() => {
        open = !open;
        if (open) void loadBacklinks();
      }}
    >
      <span class="wordmark">re<span class="brand-dot">.</span>marks</span>
      {#if count > 0}
        <span class="count">{count}</span>
      {/if}
    </button>
  </div>

  {#if open}
    <div class="notes-popup-wrap">
      <div class="popup glass" role="dialog" aria-label="re.marks">
        <header>
          <h3>re<span class="brand-dot">.</span>marks{count > 0 ? ` (${count})` : ''}</h3>
          <div class="review-actions">
            <button onclick={exportReview} title="Write every annotation to a review file beside the document">
              Export
            </button>
            <button onclick={importReview} title="Read a review file back in">
              Import
            </button>
          </div>
        </header>
        {#if count === 0}
          <p class="empty-state">
            No re.marks yet. Pick the re.mark tool (or press <kbd>3</kbd>),
            then click somewhere in the text.
          </p>
        {:else}
          <ul>
            {#each rows as n (n.note.id)}
              <li class:resolved={n.note.status === 'resolved'} class:reply={n.reply}>
                <button class="note-row" onclick={() => jumpTo(n.range)}>
                  <span class="dot" aria-hidden="true"></span>
                  <div class="text">
                    <div class="quote">{n.context || excerpt(n.note.anchor.text)}</div>
                    {#if n.note.body}
                      <div class="body">{excerpt(n.note.body, 120)}</div>
                    {:else}
                      <div class="body empty">(empty re.mark)</div>
                    {/if}
                  </div>
                </button>
                {#if !n.reply}
                  <button
                    class="reply"
                    aria-label="Reply to this re.mark"
                    title="Reply"
                    onclick={() => startReply(n.note.id)}
                  >↩</button>
                {/if}
                <button
                  class="status"
                  aria-label={n.note.status === 'resolved' ? 'Reopen this re.mark' : 'Mark this re.mark resolved'}
                  title={n.note.status === 'resolved' ? 'Reopen' : 'Resolve'}
                  onclick={() => toggleStatus(n.note)}
                >{n.note.status === 'resolved' ? '↺' : '✓'}</button>
              </li>
              {#if replyingTo === n.note.id}
                <li class="reply-box">
                  <textarea bind:value={replyText} placeholder="Reply…" rows="2" aria-label="Reply"></textarea>
                  <div class="reply-actions">
                    <button onclick={() => (replyingTo = null)}>Cancel</button>
                    <button class="primary" onclick={() => sendReply(n.note)}>Reply</button>
                  </div>
                </li>
              {/if}
            {/each}
          </ul>
        {/if}
        <section class="linked">
          <h4>Linked from</h4>
          {#if !$vaultRoot}
            <p class="empty-state">Open a folder as the vault (Ctrl+P → “Open a folder as the vault”) to see links here.</p>
          {:else if backlinksBusy}
            <p class="empty-state">Looking through the vault…</p>
          {:else if backlinks.length === 0}
            <p class="empty-state">No other note links to this one.</p>
          {:else}
            <ul>
              {#each backlinks as b (b.path + ':' + b.line)}
                <li>
                  <button class="note-row" onclick={() => openBacklink(b)}>
                    <span class="dot back" aria-hidden="true"></span>
                    <div class="text">
                      <div class="quote">{b.rel}:{b.line}</div>
                      <div class="body">{excerpt(b.text, 90)}</div>
                    </div>
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      </div>
    </div>
  {/if}
{/if}

<style>
  /* Sits to the LEFT of the ToC button (left:144), with an 8px gap.
     We anchor the pill's RIGHT edge at 136px from the viewport's left
     so the gap stays consistent regardless of how wide the wordmark +
     count grow. Same vertical level (bottom:68) so the two read as a
     "navigation tools" cluster above the bottom-left zoom + Reader
     stack.
     z-index 110 puts the wrap above WelcomeDismiss (z:100) so the
     expanding popup doesn't get visually covered by the dismiss text
     when both are visible at the same time. */
  .notes-pill-wrap {
    position: fixed;
    bottom: 68px;
    right: calc(100% - 136px);
    z-index: 110;
  }
  /* The popup is wider (360px) than the gap between the pill and the
     left edge of the screen, so it can't expand straight up from the
     pill without clipping. Instead, anchor it at the same x as the
     zoom controls (left:22) and float it above the pill row. */
  .notes-popup-wrap {
    position: fixed;
    /* pill bottom 68 + pill height 38 + 8px gap = 114 */
    bottom: 114px;
    left: 22px;
    z-index: 110;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    /* Match the ToC button's 38px height so the two pills sit on the
       same baseline. Padding tuned to keep the wordmark optically
       centred at the new height. */
    padding: 8px 16px;
    height: 38px;
    background: var(--glass-fill);
    border: 1px solid var(--glass-border);
    color: var(--fg-1);
    cursor: pointer;
    transition: color 0.15s ease, background 0.15s ease;
  }
  .pill:hover {
    color: var(--fg-0);
    background: rgba(255, 255, 255, 0.06);
  }
  .pill[aria-expanded='true'] {
    color: var(--fg-0);
    background: var(--accent-soft);
  }
  /* "re.marks" wordmark — same typography + accent dot as the re.md
     mark next to the hamburger, just shorter. Consistent brand
     vocabulary for "the place your annotations live".

     inline-block + position:relative gives the orbiting dot a
     containing block to position against. isolation: isolate creates
     a stacking context so the orbit's z-index:-1 stays ABOVE the
     pill's glass background (which lives outside this context) but
     BELOW the inline letters of "re.marks" — that's how the dot can
     pass behind the text without falling out the back of the pill. */
  .wordmark {
    display: inline-block;
    position: relative;
    isolation: isolate;
    font-family: var(--font-sans);
    font-size: 14px;
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1;
    color: inherit;
  }
  /* At rest the dot is the literal "." character. On hover (or while
     the popup is open) the period fades out and a ::after pseudo on
     .wordmark takes its place — orbiting the entire word, passing in
     front of the text on the lower half of the orbit and behind it
     on the upper half. */
  .brand-dot {
    color: var(--accent);
    transition: color 0.2s ease;
  }
  .pill:hover .brand-dot,
  .pill[aria-expanded='true'] .brand-dot {
    color: transparent;
  }

  /* Orbiting dot. The animation always runs but is paused at rest
     and only fades in on hover/open, so the pill is dormant when not
     interacted with and the dot picks up at a sensible orbit
     position when the user re-hovers. */
  .wordmark::after {
    content: '';
    position: absolute;
    top: 50%;
    left: 50%;
    width: 8px;
    height: 8px;
    margin: -4px 0 0 -4px;
    border-radius: 999px;
    background: var(--accent);
    box-shadow: 0 1px 3px rgba(139, 127, 255, 0.5);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.25s ease;
    animation:
      orbit 4.5s linear infinite paused,
      orbitDepth 4.5s steps(2, jump-none) infinite paused;
  }
  .pill:hover .wordmark::after,
  .pill[aria-expanded='true'] .wordmark::after {
    opacity: 1;
    animation-play-state: running, running;
  }

  /* Elliptical orbit (rx=40, ry≈9) traced by an animated transform
     chain. The trick: scaleY(0.225) on the OUTSIDE squashes the
     rotation into an ellipse so the orbit fits inside the pill's
     38px height; scaleY(4.44) on the INSIDE pre-stretches the dot
     so it ends up a perfect circle once the outer squash applies.
     The two cancel for axis-aligned points and the dot's bounding
     box stays a constant 8x8 throughout the orbit. */
  @keyframes orbit {
    from { transform: scaleY(0.225) rotate(0deg)   translate(40px, 0) rotate(0deg)   scaleY(4.44); }
    to   { transform: scaleY(0.225) rotate(360deg) translate(40px, 0) rotate(-360deg) scaleY(4.44); }
  }

  /* Depth flip at the side crossings of the orbit. Going clockwise
     from 3 o'clock:
       0% .. 50%  — front half (passes through 6 o'clock, below text)
       50% .. 100% — back half (passes through 12 o'clock, above text)
     `steps(2, jump-none)` gives a clean discrete jump at exactly 50%
     instead of integer-interpolating z-index across the whole cycle. */
  @keyframes orbitDepth {
    0%   { z-index: 2; }
    100% { z-index: -1; }
  }

  @media (prefers-reduced-motion: reduce) {
    .wordmark::after { animation: none; }
  }
  .count {
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    color: var(--accent);
  }

  /* The popup uses the same translucent + backdrop-filtered look as
     the hamburger menu (via the .glass class on the element).
     Background, border, blur, shadow, and border-radius all come from
     .glass — we only set sizing + layout here. */
  .popup {
    width: min(360px, calc(100vw - 44px));
    max-height: min(420px, 60vh);
    padding: 6px;
    display: flex;
    flex-direction: column;
  }
  header {
    padding: 6px 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  /* Export / Import: the review file beside the document. */
  .review-actions {
    display: flex;
    gap: 4px;
  }
  .review-actions button {
    font-family: var(--font-sans);
    font-size: 11px;
    padding: 3px 8px;
    border-radius: 6px;
    border: 1px solid var(--glass-border);
    background: transparent;
    color: var(--fg-1);
    cursor: pointer;
  }
  .review-actions button:hover {
    background: var(--accent-soft);
    color: var(--fg-0);
  }
  h3 {
    margin: 0;
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--fg-1);
  }
  /* The brand-dot in the popup header matches the dot in the pill so
     the popup reads as a continuation of the wordmark. */
  h3 .brand-dot {
    color: var(--accent);
  }
  .empty-state {
    margin: 4px 8px 8px;
    font-family: var(--font-sans);
    font-size: 12px;
    line-height: 1.5;
    color: var(--fg-2);
  }
  .empty-state kbd {
    background: var(--bg-2);
    border: 1px solid var(--glass-border);
    border-radius: 4px;
    padding: 1px 5px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--fg-1);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  li {
    margin: 0;
    display: flex;
    align-items: flex-start;
  }
  /* Resolved ones stay listed, quieter, until reopened. */
  li.resolved .text {
    opacity: 0.55;
  }
  li.resolved .dot {
    background: transparent;
    border: 1px solid var(--fg-2);
    box-shadow: none;
  }
  /* Other notes of the vault that link here. */
  .linked {
    border-top: 1px solid var(--glass-border);
    padding-top: 4px;
  }
  .linked h4 {
    margin: 4px 8px 2px;
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.02em;
    text-transform: uppercase;
    color: var(--fg-2);
  }
  .linked ul {
    max-height: 150px;
    overflow-y: auto;
  }
  .dot.back {
    background: var(--fg-2);
    box-shadow: none;
  }

  /* A reply sits under what it answers, marked by a line on the left. */
  li.reply {
    padding-left: 16px;
    border-left: 1px solid var(--glass-border);
    margin-left: 13px;
  }
  li.reply .dot {
    background: var(--fg-2);
    box-shadow: none;
  }
  .reply {
    flex: none;
    width: 26px;
    height: 26px;
    margin-top: 2px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-2);
    cursor: pointer;
    font-size: 13px;
    line-height: 1;
  }
  .reply:hover {
    background: var(--accent-soft);
    color: var(--fg-0);
  }
  .reply-box {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 4px 10px 8px 33px;
  }
  .reply-box textarea {
    width: 100%;
    box-sizing: border-box;
    resize: vertical;
    border: 1px solid var(--glass-border);
    border-radius: 6px;
    background: transparent;
    color: var(--fg-0);
    font-family: var(--font-sans);
    font-size: 12px;
    padding: 5px 7px;
  }
  .reply-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  .reply-actions button {
    border: 1px solid var(--glass-border);
    border-radius: 6px;
    background: transparent;
    color: var(--fg-1);
    font-family: var(--font-sans);
    font-size: 11px;
    padding: 3px 10px;
    cursor: pointer;
  }
  .reply-actions .primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  .status {
    flex: none;
    width: 26px;
    height: 26px;
    margin-top: 2px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-2);
    cursor: pointer;
    font-size: 12px;
    line-height: 1;
  }
  .status:hover {
    background: var(--accent-soft);
    color: var(--fg-0);
  }
  .note-row {
    width: 100%;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 10px;
    background: transparent;
    border: 0;
    border-radius: 8px;
    cursor: pointer;
    text-align: left;
    color: var(--fg-1);
    font-family: var(--font-sans);
    font-size: 12px;
    line-height: 1.4;
    transition: background 0.12s ease, color 0.12s ease;
  }
  .note-row:hover {
    background: var(--accent-soft);
    color: var(--fg-0);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--accent);
    box-shadow: 0 1px 3px rgba(139, 127, 255, 0.5);
    margin-top: 4px;
    flex-shrink: 0;
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  /* Quote can span multiple lines now that it carries sentence context.
     Cap at three lines with line-clamp ellipsis so a verbose 5-sentence
     setting still renders compactly. */
  .quote {
    color: var(--fg-2);
    font-size: 11px;
    font-style: italic;
    line-height: 1.45;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .body {
    color: var(--fg-0);
    font-weight: 500;
    line-height: 1.4;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .body.empty {
    color: var(--fg-2);
    font-weight: 400;
    font-style: italic;
  }
</style>
