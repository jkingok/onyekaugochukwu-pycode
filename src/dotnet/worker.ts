// The C# engine: .NET's WebAssembly runtime with Roslyn, in a Web Worker.
//
// Every engine file is requested from the main thread ("asset" messages),
// because a worker started from a page opened from disk can't fetch files
// itself. The user's files live in /workspace in the runtime's in-memory file
// system, which this worker saves to IndexedDB so they survive reloads.
//
// Console input: the C# side calls request() and this worker blocks on
// shared memory (Atomics.wait) until the terminal answers. That needs a
// cross-origin-isolated page (the hosted site or the installed app).

type Msg =
  | { type: 'call'; id: number; method: string; args: any[] }
  | { type: 'asset-reply'; id: number; bytes?: Uint8Array; error?: string };

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
const decoder = new TextDecoder();
const ROOT = '/workspace';

/* ---------------- engine files via the main thread ---------------- */

let nextId = 1;
const assetWaits = new Map<number, { resolve: (b: Uint8Array) => void; reject: (e: Error) => void }>();
function requestAsset(name: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    assetWaits.set(id, { resolve, reject });
    post({ type: 'asset', id, name });
  });
}

/* ---------------- output ---------------- */

let target = 'term';
// flow: [Ctrl+C pressed, characters sent but not yet shown by the terminal]
let flow: Int32Array | null = null;
const BACKLOG = 256 * 1024;

function write(text: string, error: boolean) {
  if (!text) return;
  if (flow) {
    // A program printing in a tight loop mustn't swamp the page: wait for the terminal to catch up.
    while (Atomics.load(flow, 1) > BACKLOG && !Atomics.load(flow, 0)) Atomics.wait(flow, 1, Atomics.load(flow, 1), 100);
    Atomics.add(flow, 1, text.length);
  }
  post({ type: 'event', event: 'stream', data: { target, name: error ? 'stderr' : 'stdout', text } });
}

/* ---------------- input, keys and Ctrl+C (shared memory) ---------------- */

// reply: [state, length, ...utf8]; state 0 = waiting, 1 = text, 2 = end of input, 3 = Ctrl+C
let reply: Int32Array | null = null;
// keys: [head, tail, ...ring of UTF-16 code units, each key ending with 0]
let keys: Int32Array | null = null;
const KEY_RING = 4096;

function popKey(): string | null {
  if (!keys) return null;
  let tail = Atomics.load(keys, 1);
  if (tail === Atomics.load(keys, 0)) return null;
  let s = '';
  for (;;) {
    const c = keys[2 + tail];
    tail = (tail + 1) % KEY_RING;
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  Atomics.store(keys, 1, tail);
  return s;
}

function drainKeys(): string {
  let all = '';
  for (let k = popKey(); k !== null; k = popKey()) all += k;
  return all;
}

const NO_INPUT =
  'Console input needs the hosted csharpcode site or the installed app. The single csharpcode.html file can\'t pause a program while it waits for typing.';

function request(kind: string, arg: string | null): string | null {
  if (kind === 'key') {
    const k = popKey();
    if (k !== null) return k;
  }
  if (!reply) {
    if (kind === 'line' || kind === 'key') throw new Error(NO_INPUT);
    return null;
  }
  if (flow && Atomics.load(flow, 0)) return '\u0003';
  if (kind === 'line') arg = drainKeys();
  Atomics.store(reply, 0, 0);
  post({ type: 'event', event: 'input', data: { target, kind, arg } });
  Atomics.wait(reply, 0, 0);
  const state = Atomics.load(reply, 0);
  if (state === 2) return null;
  if (state === 3) return '\u0003';
  const len = Atomics.load(reply, 1);
  return decoder.decode(new Uint8Array(reply.buffer, 8, len).slice());
}

const host = {
  write,
  request,
  keyAvailable: () => !!keys && Atomics.load(keys, 0) !== Atomics.load(keys, 1),
  interrupted: () => !!flow && Atomics.load(flow, 0) !== 0,
  status: (text: string) => post({ type: 'event', event: 'status', data: { text } }),
};

/* ---------------- the .NET runtime ---------------- */

let FS: any;
let exports: any;
let ready: Promise<void>;

const FAKE_BASE = 'https://csharpcode.invalid/_framework/';

async function startRuntime(boot: { files: string[] }) {
  // Without this, dotnet.js thinks a worker is one of its own threads and never starts.
  (self as any).dotnetSidecar = true;
  const blobs = new Map<string, string>();
  const blobUrl = async (name: string) => {
    if (!blobs.has(name)) {
      // The runtime works out file names from its own address, which a blob: URL
      // doesn't have. Give it a made-up one; every file is supplied below anyway.
      const code = decoder.decode(await requestAsset('dotnet/' + name)).replace(/import\.meta\.url/g, JSON.stringify(FAKE_BASE + name));
      blobs.set(name, URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    }
    return blobs.get(name)!;
  };
  // The runtime's other two modules are imported by dotnet.js; hand it blob URLs.
  await Promise.all(['dotnet.runtime.js', 'dotnet.native.js'].map(blobUrl));
  const { dotnet } = await import(/* @vite-ignore */ await blobUrl('dotnet.js'));
  const files = new Set(boot.files);
  const rt = await dotnet
    .withResourceLoader((type: string, name: string) => {
      if (type === 'dotnetjs' || type === 'js-module-runtime' || type === 'js-module-native') return blobs.get(name) ?? blobUrl(name);
      if (!files.has(name)) return undefined;
      return requestAsset('dotnet/' + name).then(
        (bytes) => new Response(bytes as BodyInit, { headers: { 'Content-Type': name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } }),
      );
    })
    .withConfig({ disableIntegrityCheck: true })
    .create();
  rt.setModuleImports('host', host);
  FS = rt.Module.FS;
  exports = (await rt.getAssemblyExports('CSharpCode.Engine.dll')).CSharpCode.Exports;
}

/* ---------------- saving files in IndexedDB ---------------- */

interface Saved {
  path: string;
  dir: boolean;
  mtime: number;
  data?: Uint8Array;
}

let db: IDBDatabase;
const seen = new Map<string, string>(); // path -> "mtime:size" last saved

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('csharpcode-workspace', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'path' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function loadFiles() {
  db = await openDb();
  const all: Saved[] = await new Promise((resolve, reject) => {
    const r = db.transaction('files').objectStore('files').getAll();
    r.onsuccess = () => resolve(r.result as Saved[]);
    r.onerror = () => reject(r.error);
  });
  FS.mkdirTree(ROOT);
  all.sort((a, b) => a.path.localeCompare(b.path));
  for (const f of all) {
    try {
      if (f.dir) FS.mkdirTree(f.path);
      else {
        FS.mkdirTree(f.path.slice(0, f.path.lastIndexOf('/')));
        FS.writeFile(f.path, f.data ?? new Uint8Array());
      }
      FS.utime(f.path, f.mtime, f.mtime);
    } catch (e) {
      console.warn('csharpcode: could not restore', f.path, e);
    }
  }
  for (const [path, sig] of snapshot()) seen.set(path, sig);
}

function snapshot(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of FS.readdir(dir)) {
      if (name === '.' || name === '..') continue;
      const p = `${dir}/${name}`;
      const st = FS.stat(p);
      const isDir = FS.isDir(st.mode);
      out.set(p, isDir ? 'dir' : `${Number(st.mtime)}:${st.size}`);
      if (isDir) walk(p);
    }
  };
  walk(ROOT);
  return out;
}

let saving: Promise<void> = Promise.resolve();
/** Saves files that changed since the last save. */
function syncFs(): Promise<void> {
  saving = saving.then(async () => {
    const now = snapshot();
    const tx = db.transaction('files', 'readwrite');
    const store = tx.objectStore('files');
    for (const [path, sig] of now) {
      if (seen.get(path) === sig) continue;
      const dir = sig === 'dir';
      const st = FS.stat(path);
      store.put({ path, dir, mtime: Number(st.mtime), data: dir ? undefined : FS.readFile(path) } satisfies Saved);
    }
    for (const path of seen.keys()) if (!now.has(path)) store.delete(path);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    seen.clear();
    for (const [p, s] of now) seen.set(p, s);
  }).catch((e) => console.warn('csharpcode: saving files failed', e));
  return saving;
}

let syncTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSync() {
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncFs(), 400);
}

async function init(opts: { boot: { files: string[] }; reply?: SharedArrayBuffer; keys?: SharedArrayBuffer; interrupt?: SharedArrayBuffer }) {
  if (opts.reply) reply = new Int32Array(opts.reply);
  if (opts.keys) keys = new Int32Array(opts.keys);
  if (opts.interrupt) flow = new Int32Array(opts.interrupt);
  post({ type: 'event', event: 'status', data: { text: 'Starting .NET…' } });
  await startRuntime(opts.boot);
  await loadFiles();
  FS.chdir(ROOT);
  post({ type: 'event', event: 'status', data: { text: 'Warming up the C# compiler…' } });
  return JSON.parse(await exports.Init());
}

async function withTarget<T>(t: string, fn: () => Promise<T>): Promise<T> {
  target = t;
  if (flow) {
    Atomics.store(flow, 0, 0);
    Atomics.store(flow, 1, 0);
  }
  if (keys) Atomics.store(keys, 1, Atomics.load(keys, 0));
  post({ type: 'event', event: 'busy', data: { busy: true, target: t } });
  try {
    return await fn();
  } finally {
    post({ type: 'event', event: 'busy', data: { busy: false, target: t } });
    scheduleSync();
  }
}

const json = async (p: Promise<string> | string) => JSON.parse(await p);

const handlers: Record<string, (...args: any[]) => any> = {
  async init(opts) {
    let info: any;
    ready = (async () => {
      info = await init(opts);
    })();
    await ready;
    return info;
  },

  /* ---- files ---- */
  list(dir: string) {
    return FS.readdir(dir)
      .filter((n: string) => n !== '.' && n !== '..')
      .map((name: string) => {
        const st = FS.stat(`${dir}/${name}`);
        return { name, dir: FS.isDir(st.mode), size: st.size, mtime: Number(st.mtime) };
      });
  },
  read(path: string, binary = false) {
    return binary ? FS.readFile(path) : FS.readFile(path, { encoding: 'utf8' });
  },
  async write(path: string, data: string | Uint8Array) {
    const dir = path.slice(0, path.lastIndexOf('/'));
    if (dir) FS.mkdirTree(dir);
    FS.writeFile(path, data);
    await syncFs();
  },
  async mkdir(path: string) {
    FS.mkdirTree(path);
    await syncFs();
  },
  async rename(from: string, to: string) {
    FS.rename(from, to);
    await syncFs();
  },
  async remove(path: string) {
    const rm = (p: string) => {
      if (FS.isDir(FS.stat(p).mode)) {
        for (const n of FS.readdir(p)) if (n !== '.' && n !== '..') rm(`${p}/${n}`);
        FS.rmdir(p);
      } else FS.unlink(p);
    };
    rm(path);
    await syncFs();
  },
  exists(path: string) {
    return FS.analyzePath(path).exists;
  },
  isDir(path: string) {
    const a = FS.analyzePath(path);
    return a.exists && FS.isDir(a.object.mode);
  },
  chdir(path: string) {
    FS.chdir(path);
  },
  sync: () => syncFs(),
  exportZip(state: string) {
    return exports.ExportZip(state) as Uint8Array;
  },
  async restoreZip(data: Uint8Array) {
    const state = exports.RestoreZip(data) as string;
    await syncFs();
    return state;
  },

  /* ---- running code ---- */
  run(mode: 'file' | 'project', path: string, argv: string[], cwd: string, t = 'term') {
    return withTarget(t, () => exports.Run(mode, path, JSON.stringify(argv), cwd));
  },
  build(mode: 'file' | 'project', path: string, cwd: string) {
    return withTarget('term', () => exports.Build(mode, path, cwd));
  },
  test(dir: string, filter: string | null, cwd: string) {
    return withTarget('term', () => exports.Test(dir, filter, cwd));
  },
  replStart: () => exports.ReplStart(),
  replPush(line: string) {
    return withTarget('term', () => exports.ReplPush(line));
  },
  replCancel: () => exports.ReplCancel(),
  packages(command: string, args: string[]) {
    return withTarget('term', () => exports.Package(command, JSON.stringify(args)));
  },

  /* ---- IntelliSense ---- */
  warm: () => exports.Warm(),
  complete: (path: string, src: string, line: number, col: number) => json(exports.Complete(path, src, line, col)),
  completionDoc: (i: number) => json(exports.CompletionDoc(i)),
  hover: (path: string, src: string, line: number, col: number) => json(exports.Hover(path, src, line, col)),
  signatures: (path: string, src: string, line: number, col: number) => json(exports.Signatures(path, src, line, col)),
  definition: (path: string, src: string, line: number, col: number) => json(exports.Definition(path, src, line, col)),
  diagnostics: (path: string, src: string) => json(exports.Diagnostics(path, src)),
  format: (path: string, src: string) => exports.Format(path, src),
};

/** File-system errors are plain objects with an errno; make them readable. */
function describeError(err: any): string {
  if (err?.message) return String(err.message);
  if (typeof err?.errno === 'number') {
    const names: Record<number, string> = { 44: 'File or folder not found', 20: 'Already exists', 54: 'Not a folder', 31: 'Is a folder', 55: 'Folder is not empty', 2: 'Permission denied' };
    return names[err.errno] ?? `File system error (errno ${err.errno})`;
  }
  return String(err);
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const m = e.data;
  if (m.type === 'asset-reply') {
    const w = assetWaits.get(m.id);
    assetWaits.delete(m.id);
    if (m.error) w?.reject(new Error(m.error));
    else w?.resolve(m.bytes!);
    return;
  }
  if (m.type !== 'call') return;
  try {
    if (m.method !== 'init') await ready;
    const value = await handlers[m.method](...m.args);
    post({ type: 'result', id: m.id, value }, value instanceof Uint8Array ? [value.buffer as ArrayBuffer] : []);
  } catch (err: any) {
    post({ type: 'result', id: m.id, error: describeError(err) });
  }
};
