import {
  copyFileSync,
  cpSync,
  lstatSync,
  readdirSync,
  realpathSync,
  unlinkSync,
} from 'node:fs';
import { join, sep } from 'node:path';

/** Portable signed trees contain regular files. Resolve links only inside the pinned input. */
export function materializeSymlinks(directory) {
  const root = realpathSync(directory);
  const visited = new Set();
  const active = new Set();
  const walk = (dir) => {
    if (active.has(dir)) throw new Error('cyclic directory link in input');
    if (visited.has(dir)) return;
    active.add(dir);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isSymbolicLink()) {
        const target = realpathSync(path);
        if (!target.startsWith(root + sep))
          throw new Error('link outside input tree');
        const stat = lstatSync(target);
        if (!stat.isFile() && !stat.isDirectory())
          throw new Error('special file in input');
        if (stat.isDirectory()) walk(target);
        unlinkSync(path);
        if (stat.isDirectory()) cpSync(target, path, { recursive: true });
        else copyFileSync(target, path);
      }
    }
    active.delete(dir);
    visited.add(dir);
  };
  walk(root);
}
