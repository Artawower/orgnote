import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export const RECOVERY_DIR = '.sync-state';
const folded = (name: string) => name.normalize('NFC').toLowerCase();

export function checkNames(names: string[]): void {
  if (new Set(names.map(folded)).size !== names.length) {
    throw new Error('Ambiguous case or Unicode spelling in vault');
  }
}

const checkComponent = (name: string): void => {
  if (!name || name === '.' || name === '..' || /[\\:\0]/.test(name)) {
    throw new Error('Invalid vault path');
  }
  if (process.platform === 'win32' && /[. ]$/.test(name)) {
    throw new Error('Ambiguous Windows path');
  }
};

export const vaultPaths = (rootPath: string) => {
  const root = realpathSync.native(rootPath);
  const identity = lstatSync(root);
  const resolve = (path: string, internal = false): string => {
    const current = lstatSync(root);
    if (
      !current.isDirectory() ||
      current.dev !== identity.dev ||
      current.ino !== identity.ino
    ) {
      throw new Error('Vault root changed');
    }
    if (path === '/') return root;
    const parts = path.replace(/^\//, '').split('/');
    if (!internal && folded(parts[0]) === RECOVERY_DIR)
      throw new Error('Reserved vault path');
    return parts.reduce(checkedChild, root);
  };
  return { root, resolve };
};

function checkedChild(parent: string, name: string): string {
  checkComponent(name);
  const path = join(parent, name);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error('Unsafe vault symlink');
  if (stat && !stat.isDirectory() && !stat.isFile())
    throw new Error('Unsupported vault entry');
  if (stat && realpathSync.native(path) !== path)
    throw new Error('Ambiguous vault path');
  if (!stat && lstatSync(parent, { throwIfNoEntry: false })) {
    checkNames([...readdirSync(parent), name]);
  }
  return path;
}
