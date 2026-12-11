// The "annotations file changed by another program" decision: which dialog
// is up, and for which tab. Kept apart from save.ts and tabs.ts so both can
// ask without importing each other.

import { get } from 'svelte/store';
import { activeModal, openModal } from '../stores/modals';
import { sessions, type DocSession } from '../stores/sessions';

// Shows this tab's dialog unless one is already up. One decision at a time:
// an edit conflict or another tab's sidecar conflict comes first, and the
// next is asked for once it is settled.
export function askAboutSidecarConflict(session: DocSession): void {
  const m = get(activeModal);
  if (m?.kind === 'sidecar-conflict' && m.sessionId === session.id) return;
  if (m?.kind === 'sidecar-conflict' || m?.kind === 'edit-conflict') return;
  openModal({ kind: 'sidecar-conflict', sessionId: session.id });
}

// After one is settled, the next tab waiting on a sidecar decision.
export function askAboutNextSidecarConflict(): void {
  const next = get(sessions).find((s) => s.sidecarConflict !== null && !s.closed);
  if (next) askAboutSidecarConflict(next);
}

// A tab whose annotations file changed under it, blocking a close.
export function unresolvedSidecarConflict(): DocSession | null {
  return get(sessions).find((s) => s.sidecarConflict !== null && !s.closed) ?? null;
}
