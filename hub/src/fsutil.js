// Permission checks and small file helpers. Anything private must belong to the running user
// and be closed to group and others; otherwise the signer refuses to work.
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

export class PermissionError extends Error {}

export function checkPrivate(path, kind, uid = process.getuid()) {
  const info = lstatSync(path);
  if (info.isSymbolicLink()) throw new PermissionError(`${path}: symbolic links are not accepted`);
  if (kind === 'dir' ? !info.isDirectory() : !info.isFile()) throw new PermissionError(`${path}: not a ${kind}`);
  if (info.uid !== uid) throw new PermissionError(`${path}: must be owned by the signer user`);
  if (info.mode & 0o077) {
    throw new PermissionError(`${path}: mode ${(info.mode & 0o777).toString(8)} is too open (need ${kind === 'dir' ? '700' : '600'})`);
  }
}

// No parent directory may let someone else rename or replace the data directory.
export function checkAncestors(path, uid = process.getuid()) {
  let current = realpathSync(path);
  while (dirname(current) !== current) {
    current = dirname(current);
    const info = lstatSync(current);
    if (info.uid !== 0 && info.uid !== uid) throw new PermissionError(`${current}: parent directory owned by another user`);
    if (info.mode & 0o022 && !(info.mode & 0o1000)) throw new PermissionError(`${current}: parent directory is writable by others`);
  }
}

export function readPrivate(path, maxBytes = 1_000_000) {
  checkPrivate(path, 'file');
  if (lstatSync(path).size > maxBytes) throw new Error(`${path}: file too large`);
  return readFileSync(path, 'utf8');
}

export function readPrivateJson(path) {
  const text = readPrivate(path);
  try {
    return JSON.parse(text);
  } catch {
    // The parser message quotes the input, so it is not passed on.
    throw new Error(`${path}: not valid JSON`);
  }
}

export function writeAtomic(path, text) {
  const temp = join(dirname(path), `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const handle = openSync(temp, 'wx', 0o600);
  try {
    writeSync(handle, text);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(temp, path);
}
