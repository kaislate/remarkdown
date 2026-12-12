import { describe, it, expect } from 'vitest';
import { treeOf } from '../../src/lib/vault-tree';
import type { VaultFile } from '../../src/lib/tauri-api';

const f = (rel: string): VaultFile => ({ path: `/v/${rel}`, rel, name: rel.split('/').pop()!.replace(/\.md$/, ''), aliases: [] });

describe('treeOf', () => {
  it('builds folders from paths, files at the leaves', () => {
    const tree = treeOf([f('a.md'), f('sub/b.md'), f('sub/deep/c.md')]);
    expect(tree.map((n) => n.name)).toEqual(['sub', 'a.md']);
    const sub = tree[0];
    expect(sub.path).toBeNull();
    expect(sub.children.map((n) => n.name)).toEqual(['deep', 'b.md']);
    expect(sub.children[0].children.map((n) => n.name)).toEqual(['c.md']);
    expect(sub.children[1].path).toBe('/v/sub/b.md');
  });

  it('puts folders before files, each in name order', () => {
    const tree = treeOf([f('z.md'), f('b/x.md'), f('a/y.md'), f('aa.md')]);
    expect(tree.map((n) => n.name)).toEqual(['a', 'b', 'aa.md', 'z.md']);
  });

  it('shares a folder between files', () => {
    const tree = treeOf([f('sub/a.md'), f('sub/b.md')]);
    expect(tree).toHaveLength(1);
    expect(tree[0].children.map((n) => n.name)).toEqual(['a.md', 'b.md']);
  });
});
