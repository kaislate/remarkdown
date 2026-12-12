// The vault's files as a tree, for the sidebar: folders from the relative
// paths, files at the leaves, folders first and each level in name order
// (the case is the filesystem's).

import type { VaultFile } from './tauri-api';

export interface TreeNode {
  name: string;
  // A file: where it is. A folder: null.
  path: string | null;
  children: TreeNode[];
}

export function treeOf(files: VaultFile[]): TreeNode[] {
  const root: TreeNode = { name: '', path: null, children: [] };
  for (const file of files) {
    const parts = file.rel.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    let node = root;
    for (const part of parts.slice(0, -1)) {
      let child = node.children.find((c) => c.path === null && c.name === part);
      if (!child) {
        child = { name: part, path: null, children: [] };
        node.children.push(child);
      }
      node = child;
    }
    node.children.push({ name: parts[parts.length - 1], path: file.path, children: [] });
  }
  const sort = (node: TreeNode): void => {
    node.children.sort((a, b) => (a.path === null ? 0 : 1) - (b.path === null ? 0 : 1) || a.name.localeCompare(b.name));
    node.children.forEach(sort);
  };
  sort(root);
  return root.children;
}
