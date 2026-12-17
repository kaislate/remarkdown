import { describe, it, expect } from 'vitest';
import {
  formatBytes,
  formatClock,
  formatDayLabel,
  groupByDay,
  sourceLabel,
  versionTitle,
} from '../../src/lib/history-format';
import type { Version } from '../../src/lib/remd-api';

function v(id: string, ms: number, extra: Partial<Version> = {}): Version {
  return {
    id,
    sha256: 'a'.repeat(64),
    bytes: 10,
    savedAt: new Date(ms).toISOString(),
    savedAtMs: ms,
    source: 'autosave',
    pinned: false,
    ...extra,
  };
}

describe('history-format', () => {
  it('names sources in plain words and prefers a version label', () => {
    expect(sourceLabel('baseline')).toBe('First version');
    expect(sourceLabel('autosave')).toBe('Autosave');
    expect(sourceLabel('manual')).toBe('Saved');
    expect(sourceLabel('external')).toBe('Changed outside remarkdown');
    expect(sourceLabel('restore')).toBe('Restored');
    expect(sourceLabel('restore-pre')).toBe('Before restore');
    expect(versionTitle({ source: 'manual', label: 'saved as' })).toBe('saved as');
    expect(versionTitle({ source: 'manual' })).toBe('Saved');
  });

  it('groups versions by local day, newest day first, Today and Yesterday named', () => {
    const now = new Date(2026, 5, 16, 12, 0, 0).getTime();
    const todayMorning = new Date(2026, 5, 16, 9, 5, 0).getTime();
    const todayLater = new Date(2026, 5, 16, 11, 30, 0).getTime();
    const yesterday = new Date(2026, 5, 15, 23, 0, 0).getTime();
    const older = new Date(2026, 5, 10, 8, 0, 0).getTime();
    // Newest first, as the backend returns them.
    const versions = [
      v('e', todayLater),
      v('d', todayMorning),
      v('c', yesterday),
      v('b', older),
      v('a', older - 1),
    ];
    const groups = groupByDay(versions, now);
    expect(groups.map((g) => g.label)).toEqual([
      'Today',
      'Yesterday',
      formatDayLabel(older, now),
    ]);
    expect(groups[0].items.map((x) => x.id)).toEqual(['e', 'd']);
    expect(groups[1].items.map((x) => x.id)).toEqual(['c']);
    expect(groups[2].items.map((x) => x.id)).toEqual(['b', 'a']);
  });

  it('formats clock time and bytes', () => {
    const ms = new Date(2026, 5, 16, 9, 5, 0).getTime();
    expect(formatClock(ms)).toBe('09:05');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB');
  });
});
