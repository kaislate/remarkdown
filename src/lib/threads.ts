// Notes form threads: a reply is a note whose replyTo names another note
// (an assistant's answer, or a follow-up). Grouped for display, with a
// reply whose parent is gone shown as a thread of its own (nothing is lost).
//
// The input is in document order (the sidecar's), so a thread's replies
// keep the order they were written in.

import type { Note } from './schema';

export interface Thread {
  root: Note;
  replies: Note[];
}

export function threadsOf(notes: Note[]): Thread[] {
  // Every note maps to its thread, not only the root, so a reply to a reply
  // stays in the same thread (listed after the one it answers).
  const threadOf = new Map<string, Thread>();
  const out: Thread[] = [];
  for (const note of notes) {
    const parentId = typeof note.replyTo === 'string' ? note.replyTo : null;
    const parent = parentId ? threadOf.get(parentId) : undefined;
    if (parent) {
      parent.replies.push(note);
      threadOf.set(note.id, parent);
      continue;
    }
    const thread: Thread = { root: note, replies: [] };
    threadOf.set(note.id, thread);
    out.push(thread);
  }
  return out;
}
