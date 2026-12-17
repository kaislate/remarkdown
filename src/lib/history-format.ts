// Turning version metadata into words for the history timeline: source
// names in plain language and versions grouped under day headings.

import type { Version } from './remd-api';

export const SOURCE_LABELS: Record<string, string> = {
  baseline: 'First version',
  autosave: 'Autosave',
  manual: 'Saved',
  external: 'Changed outside remarkdown',
  restore: 'Restored',
  'restore-pre': 'Before restore',
};

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

// The headline for a version row: its own label if it has one (a manual
// save note, "restored …"), otherwise the source in plain words.
export function versionTitle(v: Pick<Version, 'source' | 'label'>): string {
  if (v.label) return v.label;
  return sourceLabel(v.source);
}

export function formatClock(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function dayKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatDayLabel(ms: number, nowMs: number = Date.now()): string {
  const d = new Date(ms);
  const today = new Date(nowMs);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export interface DayGroup {
  key: string;
  label: string;
  items: Version[];
}

// Versions are expected newest first (as the backend returns them); the
// grouping keeps that order inside and across days.
export function groupByDay(versions: Version[], nowMs: number = Date.now()): DayGroup[] {
  const groups: DayGroup[] = [];
  const byKey = new Map<string, DayGroup>();
  for (const v of versions) {
    const key = dayKey(v.savedAtMs);
    let group = byKey.get(key);
    if (!group) {
      group = { key, label: formatDayLabel(v.savedAtMs, nowMs), items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(v);
  }
  return groups;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
