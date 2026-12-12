// Reader mode shows nothing but the page: every chrome layer (menu, title
// bar buttons, tabs, tool rail, minimap, panels, toggles, banners) is
// hidden by styles/reader-mode.css, the article switches to reading
// typography and the chosen reader theme, and annotations stay visible
// but can't be changed. An invisible band along the top still drags the
// window. The only way out is Esc.
//
// State is session-scoped — opening the app again starts in normal
// mode. We don't persist this because reader mode is a "while I'm
// reading" choice, not a global preference.

// Per tab: each tab remembers whether it was in reader mode. Proxy onto the
// active session's store; see sessions.ts.
import { get } from 'svelte/store';
import { activeProxy, activeSession, sessionPath } from './sessions';
import { editMode } from './edit-mode';
import { settings } from './settings';
import { activeModal } from './modals';
import { reattachTarget } from './reattach';
import { tool, setMode } from './tool';
import { tick } from 'svelte';
import { withInkTransition, INK_DRY_MS } from '../lib/ink-transition';
import type { Tool } from '../lib/schema';

export const readerMode = activeProxy((s) => s.readerMode);

// The ink-drying swap (lib/ink-transition.ts) — not under reduced motion,
// nor on the e-ink theme, which has no motion at all.
function inkAllowed(): boolean {
  if (get(settings).readerTheme === 'eink') return false;
  return !(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true);
}

function setReaderMode(on: boolean): void {
  void withInkTransition(async () => {
    readerMode.set(on);
    await tick(); // the new view is drawn before the ink starts drying
  }, inkAllowed());
}

export function toggleReaderMode() {
  // Reader mode is for reading: leave edit mode first (the normal way —
  // its pending save is flushed and the page reloads from disk).
  if (!get(readerMode) && get(editMode)) editMode.set(false);
  setReaderMode(!get(readerMode));
}

export function exitReaderMode() {
  if (get(readerMode)) setReaderMode(false);
}

// The way in straight after choosing the Reader layout on first launch:
// the dialog (closed by `close`) and the normal view dry away together,
// three times as slowly as a usual switch.
export function enterReaderModeFromOnboarding(close: () => void): void {
  if (get(editMode)) editMode.set(false);
  void withInkTransition(async () => {
    close();
    readerMode.set(true);
    await tick();
  }, inkAllowed(), INK_DRY_MS * 3);
}

// Something on top of the page that Esc should close first: a modal, a
// popover or context menu (anything with role dialog / menu that is
// actually showing), or an in-progress re-attach.
export function hasOpenLayer(): boolean {
  if (get(activeModal) !== null) return true;
  if (get(reattachTarget) !== null) return true;
  for (const el of document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"], [role="menu"]')) {
    // Chrome hidden by reader mode can still be mounted (an open ToC
    // when the user entered); it isn't on screen, so it doesn't count.
    // jsdom has no checkVisibility — there everything mounted counts.
    if (typeof el.checkVisibility !== 'function' || el.checkVisibility()) return true;
  }
  return false;
}

// Runs in the capture phase on window, i.e. before any other keydown
// handler — so it sees the layers as they were when the key was pressed,
// and a handler that closes a popover can't make the same Esc also leave
// reader mode.
function onEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  if (!get(readerMode)) return;
  if (hasOpenLayer()) return;
  exitReaderMode();
}

// Wires reader mode into the page; returns the disposer. Called once by
// App.svelte.
//  - body.reader-mode + body[data-reader-theme] drive reader-mode.css.
//  - The annotation tool is parked on 'cursor' while reading (highlights,
//    re.marks and drawings are read-only) and handed back on the way out —
//    including when the user switches to a tab that isn't in reader mode.
export function installReaderMode(): () => void {
  let parkedTool: Tool | null = null;

  const unsubMode = readerMode.subscribe((on) => {
    document.body.classList.toggle('reader-mode', on);
    if (on && parkedTool === null) {
      parkedTool = get(tool).mode;
      if (parkedTool !== 'cursor') setMode('cursor');
    } else if (!on && parkedTool !== null) {
      const back = parkedTool;
      parkedTool = null;
      if (get(tool).mode !== back) setMode(back);
    }
  });

  const unsubTheme = settings.subscribe((s) => {
    document.body.dataset.readerTheme = s.readerTheme;
    document.body.classList.toggle('reader-minimap', s.readerMinimap);
    document.body.classList.toggle('reader-nav-left', s.readerNav === 'left');
    // "Show the tabs while reading" (styles/reader-mode.css keeps them,
    // quiet until pointed at).
    document.body.classList.toggle('reader-tabs', s.readerTabs);
  });

  // "Enter reader mode when switching tabs": the newly shown tab goes into
  // reader mode too. Off, each tab keeps the mode it was left in - which is
  // the point of the setting, since a document read in the background no
  // longer comes up in reader mode by itself (stores/doc.ts).
  let lastActive = get(activeSession).id;
  const unsubSwitch = activeSession.subscribe((s) => {
    if (s.id === lastActive) return;
    lastActive = s.id;
    // Only a tab with a document: closing the last one makes an empty
    // session, and that is not somewhere to start reading.
    if (sessionPath(s) !== null && get(settings).readerOnTabSwitch && !get(s.editMode) && !get(s.readerMode)) {
      s.readerMode.set(true);
    }
  });

  window.addEventListener('keydown', onEscape, true);

  return () => {
    unsubMode();
    unsubTheme();
    unsubSwitch();
    window.removeEventListener('keydown', onEscape, true);
  };
}
