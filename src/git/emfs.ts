// isomorphic-git wants a Node-style promise fs; this adapts Pyodide's
// (Emscripten's) synchronous FS to that shape, with Node-style error codes.
import type { GitFs } from './git';

const CODES: Record<number, string> = { 44: 'ENOENT', 20: 'EEXIST', 54: 'ENOTDIR', 55: 'ENOTEMPTY', 31: 'EISDIR', 2: 'EACCES' };

export function emscriptenFs(FS: any): GitFs {
  const wrap =
    <A extends any[], R>(fn: (...a: A) => R) =>
    async (...a: A): Promise<R> => {
      try {
        return fn(...a);
      } catch (e: any) {
        const code = CODES[e?.errno] ?? 'EIO';
        const err: any = new Error(`${code}: ${a[0]}`);
        err.code = code;
        throw err;
      }
    };
  const stat = (st: any) => {
    const ms = (t: any) => (t instanceof Date ? t.getTime() : typeof t === 'number' ? t : 0);
    const mtimeMs = st.mtimeMs ?? ms(st.mtime);
    const ctimeMs = st.ctimeMs ?? ms(st.ctime);
    return {
      mode: st.mode,
      size: st.size,
      ino: st.ino,
      uid: st.uid,
      gid: st.gid,
      dev: st.dev,
      mtimeMs,
      ctimeMs,
      type: FS.isDir(st.mode) ? 'dir' : FS.isLink(st.mode) ? 'symlink' : 'file',
      isFile: () => FS.isFile(st.mode),
      isDirectory: () => FS.isDir(st.mode),
      isSymbolicLink: () => FS.isLink(st.mode),
    };
  };
  return {
    readFile: wrap((p: string, opts?: any) => {
      const enc = typeof opts === 'string' ? opts : opts?.encoding;
      return enc === 'utf8' ? FS.readFile(p, { encoding: 'utf8' }) : FS.readFile(p);
    }),
    writeFile: wrap((p: string, data: any) => {
      FS.writeFile(p, data);
    }),
    unlink: wrap((p: string) => FS.unlink(p)),
    readdir: wrap((p: string) => FS.readdir(p).filter((n: string) => n !== '.' && n !== '..')),
    mkdir: wrap((p: string) => FS.mkdir(p)),
    rmdir: wrap((p: string) => FS.rmdir(p)),
    stat: wrap((p: string) => stat(FS.stat(p))),
    lstat: wrap((p: string) => stat(FS.lstat(p))),
    readlink: wrap((p: string) => FS.readlink(p)),
    symlink: wrap((target: string, p: string) => FS.symlink(target, p)),
    chmod: wrap((p: string, mode: number) => FS.chmod(p, mode)),
  };
}
