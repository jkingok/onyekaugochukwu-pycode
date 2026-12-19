// The Python engine: Pyodide in a Web Worker.
//
// All Pyodide files are requested from the main thread through a fetch()
// shim ("pycode://assets/…"), because a worker started from a page opened
// from disk can't fetch files itself. The user's files live in /workspace,
// stored in IndexedDB so they survive reloads.
import './worker-env';
import '../git/buffer-shim';
import { runGit, findRepos, repoStatus, headText, type GitFs } from '../git/git';
import { emscriptenFs } from '../git/emfs';
import { loadPyodide, type PyodideAPI } from 'pyodide';
import createPyodideModule from 'pyodide/pyodide.asm.mjs';
import kernelSource from './kernel.py?raw';

type Msg = { type: 'call'; id: number; method: string; args: any[] } | { type: 'asset-reply'; id: number; bytes?: Uint8Array; error?: string } | { type: 'input-reply'; id: number; text: string | null };

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
const decoder = new TextDecoder();

/* ---------------- assets via the main thread ---------------- */

let nextId = 1;
const assetWaits = new Map<number, { resolve: (b: Uint8Array) => void; reject: (e: Error) => void }>();
function requestAsset(name: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    assetWaits.set(id, { resolve, reject });
    post({ type: 'asset', id, name });
  });
}

const PREFIX = 'pycode://assets/';
const realFetch = self.fetch.bind(self);
self.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith(PREFIX)) {
    const bytes = await requestAsset(decodeURIComponent(url.slice(PREFIX.length)));
    const type = url.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
    return new Response(bytes as BodyInit, { headers: { 'Content-Type': type } });
  }
  return realFetch(input, init);
}) as typeof fetch;

/* ---------------- output ---------------- */

let target = 'term';
let outBuf = '';
let errBuf = '';
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flushStreams() {
  if (outBuf) post({ type: 'event', event: 'stream', data: { target, name: 'stdout', text: outBuf } });
  if (errBuf) post({ type: 'event', event: 'stream', data: { target, name: 'stderr', text: errBuf } });
  outBuf = errBuf = '';
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
}

function write(name: 'stdout' | 'stderr', text: string) {
  if (name === 'stdout') outBuf += text;
  else errBuf += text;
  if (outBuf.length + errBuf.length > 32_000) flushStreams();
  else if (!flushTimer) flushTimer = setTimeout(flushStreams, 30);
}

// Called from Python (kernel.py) for rich output and errors.
(self as any).pycodeEmit = (kind: string, json: string) => {
  flushStreams();
  post({ type: 'event', event: kind, data: { target, ...JSON.parse(json) } });
};

/* ---------------- input() ---------------- */

const inputWaits = new Map<number, (text: string | null) => void>();
let stdinShared: Int32Array | null = null; // [state, length, ...utf8 bytes]

// With JSPI (Chrome, Edge), Python can wait for this promise directly.
(self as any).pycodeRequestInput = (prompt: string) => {
  flushStreams();
  return new Promise<string | null>((resolve) => {
    const id = nextId++;
    inputWaits.set(id, resolve);
    post({ type: 'event', event: 'input', data: { target, id, prompt } });
  });
};

// Without JSPI, block on shared memory (needs a cross-origin-isolated page).
(self as any).pycodeRequestInputSync = (prompt: string) => {
  flushStreams();
  if (!stdinShared) {
    throw new Error('input() needs Chrome or Edge, or the installed pycode app, in this browser.');
  }
  Atomics.store(stdinShared, 0, 0);
  post({ type: 'event', event: 'input', data: { target, id: -1, prompt } });
  Atomics.wait(stdinShared, 0, 0);
  if (Atomics.load(stdinShared, 0) === 2) return null;
  const len = Atomics.load(stdinShared, 1);
  const bytes = new Uint8Array(stdinShared.buffer, 8, len).slice();
  return decoder.decode(bytes);
};

/* ---------------- Pyodide ---------------- */

let py: PyodideAPI;
let kernel: any;
let ready: Promise<void>;
let syncTimer: ReturnType<typeof setTimeout> | null = null;

let gitFsCache: GitFs | null = null;
const gitFs = () => (gitFsCache ??= emscriptenFs(py.FS));

function supportsStackSwitching() {
  return 'Suspending' in WebAssembly || 'Suspender' in WebAssembly;
}

// One save to IndexedDB at a time (overlapping saves make Pyodide print a warning).
let syncChain: Promise<void> = Promise.resolve();
function syncFs(): Promise<void> {
  syncChain = syncChain.then(() => new Promise<void>((resolve) => py.FS.syncfs(false, () => resolve())));
  return syncChain;
}

function scheduleSync() {
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncFs(), 400);
}

type LockPkg = { name: string; version: string; file_name: string; package_type?: string };
let lockPackages: LockPkg[] = [];
let bundledFiles = new Set<string>();
const normName = (n: string) => n.toLowerCase().replace(/[-_.]+/g, '-');

async function init(opts: { lock: unknown; bundled?: string[]; interrupt?: SharedArrayBuffer; stdin?: SharedArrayBuffer }) {
  lockPackages = Object.values((opts.lock as { packages: Record<string, LockPkg> }).packages).filter(
    (p) => (p.package_type ?? 'package') === 'package' && !p.name.endsWith('-tests'),
  );
  bundledFiles = new Set(opts.bundled ?? []);
  py = await loadPyodide({
    indexURL: PREFIX + 'core/',
    createPyodideModule: createPyodideModule as any,
    lockFileContents: opts.lock as any,
    packageBaseUrl: PREFIX + 'pkg/',
    stdLibURL: PREFIX + 'core/python_stdlib.zip',
    stdout: (s: string) => write('stdout', s + '\n'),
    stderr: (s: string) => write('stderr', s + '\n'),
    checkAPIVersion: true,
  } as any);
  // Unbuffered output, so prompts appear before input() waits.
  py.setStdout({ write: (b: Uint8Array) => (write('stdout', decoder.decode(b)), b.length), isatty: true } as any);
  py.setStderr({ write: (b: Uint8Array) => (write('stderr', decoder.decode(b)), b.length), isatty: true } as any);
  if (opts.interrupt) py.setInterruptBuffer(new Int32Array(opts.interrupt));
  if (opts.stdin) stdinShared = new Int32Array(opts.stdin);

  const FS = py.FS;
  FS.mkdirTree('/workspace');
  FS.mount((FS as any).filesystems.IDBFS, {}, '/workspace');
  await new Promise<void>((resolve, reject) => FS.syncfs(true, (err: unknown) => (err ? reject(err) : resolve())));
  FS.chdir('/workspace');

  const mod = py.runPython(`
import sys, types
_m = types.ModuleType("_pycode")
_m.__file__ = "<pycode-kernel>"
sys.modules["_pycode"] = _m
_m
`);
  py.runPython(`exec(compile(${JSON.stringify(kernelSource)}, "<pycode-kernel>", "exec"), _m.__dict__)`, { globals: py.toPy({ _m: mod }) as any });
  kernel = mod;
}

/** Loads packages a piece of code imports (pandas, numpy…) before running it. */
async function loadImports(code: string) {
  try {
    // Polars' Parquet functions use pyarrow in the browser (see kernel.py); load it up front when needed.
    if (/\bpolars\b/.test(code) && /parquet|ipc|feather|\.arrow/i.test(code)) code += '\nimport pyarrow\n';
    await py.loadPackagesFromImports(code, {
      messageCallback: (m: string) => {
        if (/^Loading|^Loaded/.test(m)) post({ type: 'event', event: 'status', data: { text: m } });
      },
      errorCallback: (m: string) => write('stderr', m + '\n'),
    } as any);
  } catch (e: any) {
    write('stderr', `Could not load packages: ${e?.message ?? e}\n`);
  }
}

async function withTarget<T>(t: string, fn: () => Promise<T>): Promise<T> {
  target = t;
  post({ type: 'event', event: 'busy', data: { busy: true, target: t } });
  try {
    return await fn();
  } finally {
    flushStreams();
    post({ type: 'event', event: 'busy', data: { busy: false, target: t } });
    scheduleSync();
  }
}

/** Python source of the files a script imports from the workspace, so their imports load too. */
function workspaceImports(code: string, dir: string, seen = new Set<string>()): string {
  let all = code;
  for (const m of code.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)) {
    const name = (m[1] ?? m[2]).split('.')[0];
    const path = `${dir}/${name}.py`;
    if (seen.has(path)) continue;
    seen.add(path);
    try {
      all += '\n' + workspaceImports(py.FS.readFile(path, { encoding: 'utf8' }) as string, dir, seen);
    } catch {
      /* not a workspace module */
    }
  }
  return all;
}

const call = (fn: string, ...args: unknown[]) => kernel[fn].callPromising ? kernel[fn].callPromising(...args) : kernel[fn](...args);

const handlers: Record<string, (...args: any[]) => any> = {
  async init(opts) {
    ready = init(opts);
    await ready;
    return {
      python: py.runPython('import sys; sys.version.split()[0]'),
      stackSwitching: supportsStackSwitching(),
      packages: Object.keys((py as any).loadedPackages ?? {}),
    };
  },

  /* ---- files ---- */
  list(dir: string) {
    const FS = py.FS;
    return FS.readdir(dir)
      .filter((n: string) => n !== '.' && n !== '..')
      .map((name: string) => {
        const st = FS.stat(`${dir}/${name}`);
        return { name, dir: FS.isDir(st.mode), size: st.size, mtime: Number(st.mtime) };
      });
  },
  read(path: string, binary = false) {
    return binary ? py.FS.readFile(path) : py.FS.readFile(path, { encoding: 'utf8' });
  },
  exportZip(state: string) {
    const globals = py.toPy({ _pycode_state: state });
    try {
      py.runPython(`
import os
import zipfile

with zipfile.ZipFile('/tmp/pycode-backup.zip', 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for root, dirs, names in os.walk('/workspace'):
        dirs.sort()
        for name in sorted(names):
            path = os.path.join(root, name)
            archive.write(path, os.path.relpath(path, '/workspace'))
    archive.writestr('pycode-state.json', _pycode_state)
`, { globals });
    } finally {
      globals.destroy();
    }
    return py.FS.readFile('/tmp/pycode-backup.zip');
  },
  async restoreZip(data: Uint8Array) {
    py.FS.writeFile('/tmp/pycode-restore.zip', data);
    const state = py.runPython(`
import json
import os
import shutil
import stat
import tempfile
import zipfile

archive_path = '/tmp/pycode-restore.zip'
stage = tempfile.mkdtemp(prefix='.pycode-restore-', dir='/workspace')
old = None
try:
    with zipfile.ZipFile(archive_path) as archive:
        if archive.testzip() is not None:
            raise ValueError('The backup ZIP is corrupt.')
        state_entries = [item for item in archive.infolist() if item.filename == 'pycode-state.json']
        if len(state_entries) != 1 or state_entries[0].is_dir():
            raise ValueError('The backup ZIP is missing pycode browser data.')
        state = json.loads(archive.read(state_entries[0]).decode('utf-8'))
        if not isinstance(state, list):
            raise ValueError('The backup contains invalid pycode browser data.')
        keys = set()
        for item in state:
            if (not isinstance(item, list) or len(item) != 2 or
                not isinstance(item[0], str) or not item[0].startswith('pycode:') or
                item[0] == 'pycode:backup' or item[0] in keys or
                (item[1] is not None and not isinstance(item[1], str))):
                raise ValueError('The backup contains invalid pycode browser data.')
            keys.add(item[0])

        seen = set()
        for item in archive.infolist():
            if item is state_entries[0]:
                continue
            name = item.filename
            if '\\\\' in name or name.startswith('/'):
                raise ValueError('The backup contains an unsafe file path.')
            parts = name.rstrip('/').split('/')
            if not parts or any(part in ('', '.', '..') for part in parts):
                raise ValueError('The backup contains an unsafe file path.')
            if parts[0].startswith(('.pycode-restore-', '.pycode-previous-')):
                raise ValueError('The backup contains a reserved file path.')
            path = '/'.join(parts)
            if path in seen:
                raise ValueError('The backup contains duplicate file paths.')
            seen.add(path)
            mode = (item.external_attr >> 16) & 0o170000
            if mode not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError('The backup contains an unsupported file type.')
            if mode == stat.S_IFDIR and not item.is_dir():
                raise ValueError('The backup contains an unsupported file type.')
            target = os.path.join(stage, *parts)
            if item.is_dir():
                os.makedirs(target, exist_ok=True)
            else:
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with archive.open(item) as source, open(target, 'wb') as destination:
                    shutil.copyfileobj(source, destination)

    old = tempfile.mkdtemp(prefix='.pycode-previous-', dir='/workspace')
    original_names = [
        name for name in os.listdir('/workspace')
        if os.path.join('/workspace', name) not in (stage, old)
    ]
    moved_old = []
    moved_new = []
    try:
        for name in original_names:
            os.rename(os.path.join('/workspace', name), os.path.join(old, name))
            moved_old.append(name)
        for name in os.listdir(stage):
            os.rename(os.path.join(stage, name), os.path.join('/workspace', name))
            moved_new.append(name)
    except Exception:
        for name in moved_new:
            path = os.path.join('/workspace', name)
            if os.path.isdir(path):
                shutil.rmtree(path)
            elif os.path.exists(path):
                os.remove(path)
        for name in moved_old:
            os.rename(os.path.join(old, name), os.path.join('/workspace', name))
        raise
    shutil.rmtree(old)
    old = None
finally:
    if os.path.exists(stage):
        shutil.rmtree(stage)
    if old and os.path.exists(old) and not os.listdir(old):
        os.rmdir(old)
    os.remove(archive_path)
json.dumps(state)
`);
    await syncFs();
    return state;
  },
  async write(path: string, data: string | Uint8Array) {
    const dir = path.slice(0, path.lastIndexOf('/'));
    if (dir) py.FS.mkdirTree(dir);
    py.FS.writeFile(path, data);
    await syncFs();
  },
  async mkdir(path: string) {
    py.FS.mkdirTree(path);
    await syncFs();
  },
  async rename(from: string, to: string) {
    py.FS.rename(from, to);
    await syncFs();
  },
  async remove(path: string) {
    const FS = py.FS;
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
    return py.FS.analyzePath(path).exists;
  },
  isDir(path: string) {
    const a = py.FS.analyzePath(path);
    return a.exists && py.FS.isDir(a.object.mode);
  },
  chdir(path: string) {
    py.FS.chdir(path);
    py.runPython(`import os; os.chdir(${JSON.stringify(path)})`);
  },
  sync: () => syncFs(),

  /* ---- git (isomorphic-git on the same files; remotes are folders, nothing leaves the browser) ---- */
  async git(cwd: string, args: string[]) {
    const r = await runGit(gitFs(), cwd, args);
    await syncFs();
    return r;
  },
  gitRepos: () => findRepos(gitFs()),
  gitStatus: (dir: string) => repoStatus(gitFs(), dir),
  gitHeadText: (dir: string, filepath: string) => headText(gitFs(), dir, filepath),

  /* ---- running code ---- */
  async runScript(path: string, argv: string[], t = 'term') {
    return withTarget(t, async () => {
      const code = py.FS.readFile(path, { encoding: 'utf8' }) as string;
      await loadImports(workspaceImports(code, path.slice(0, path.lastIndexOf('/')) || '/workspace'));
      return await call('run_script', path, argv);
    });
  },
  async runCode(code: string, argv: string[], t = 'term') {
    return withTarget(t, async () => {
      await loadImports(code);
      return await call('run_code', code, argv);
    });
  },
  async runModule(module: string, argv: string[], t = 'term') {
    return withTarget(t, async () => {
      await loadImports(`import ${module.split('.')[0]}`);
      return await call('run_module', module, argv);
    });
  },
  async runCell(nb: string, code: string, t: string) {
    return withTarget(t, async () => {
      await loadImports(code);
      return await call('run_cell', nb, code);
    });
  },
  restartNotebook(nb: string) {
    kernel.restart(nb);
  },
  variables(nb: string) {
    return JSON.parse(kernel.variables(nb));
  },
  replStart() {
    return kernel.repl_start();
  },
  async replPush(line: string) {
    return withTarget('term', async () => {
      await loadImports(line);
      return await call('repl_push', line);
    });
  },
  async pip(args: string[]) {
    return withTarget('term', async () => {
      const [cmd, ...rest] = args;
      if (cmd === 'list') {
        const all = rest.includes('--all') || rest.includes('-a');
        const loaded = new Map<string, [string, string]>();
        for (const [n, v] of py.runPython('import importlib.metadata as m; sorted((d.metadata["Name"], d.version) for d in m.distributions())').toJs() as [string, string][])
          loaded.set(normName(n), [n, v]);
        const rows = new Map<string, { name: string; version: string; status: string }>();
        for (const p of lockPackages) {
          const offline = bundledFiles.has(p.file_name);
          if (!offline && !all) continue;
          rows.set(normName(p.name), { name: p.name, version: p.version, status: offline ? 'ready' : 'downloads when imported' });
        }
        for (const [key, [name, version]] of loaded) {
          const known = rows.get(key) ?? lockPackages.find((p) => normName(p.name) === key);
          rows.set(key, { name, version, status: known ? 'loaded' : 'installed with pip' });
        }
        const list = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
        const w = Math.max(22, ...list.map((r) => r.name.length));
        const vw = Math.max(10, ...list.map((r) => r.version.length));
        const line = (a: string, b: string, c: string) => `${a.padEnd(w)} ${b.padEnd(vw)} ${c}`;
        write('stdout', [line('Package', 'Version', 'Status'), line('-'.repeat(w), '-'.repeat(vw), '-'.repeat(24)), ...list.map((r) => line(r.name, r.version, r.status))].join('\n') + '\n');
        write('stdout', `\n${list.length} packages. "ready" packages load the first time you import them (no internet needed).\n`);
        if (!all) write('stdout', 'Run "pip list --all" to also see packages that download from the internet when imported.\n');
        return 0;
      }
      if (cmd !== 'install' || !rest.length) {
        write('stderr', 'Usage: pip install <package> …   or   pip list\n');
        return 1;
      }
      const names = rest.filter((a) => !a.startsWith('-'));
      try {
        await py.loadPackage('micropip');
        const micropip = py.pyimport('micropip');
        write('stdout', `Installing ${names.join(', ')}…\n`);
        await (micropip.install.callPromising ? micropip.install.callPromising(names) : micropip.install(names));
        write('stdout', `Successfully installed ${names.join(', ')}\n`);
        return 0;
      } catch (e: any) {
        const msg = String(e?.message ?? e).split('\n').filter(Boolean).pop() ?? String(e);
        write('stderr', `ERROR: ${msg}\n`);
        if (/pure Python 3 wheel|Can't find a pure Python/i.test(String(e?.message))) {
          write('stderr', 'This package contains compiled code that has not been built for the browser, so it can\'t be installed here.\n');
        } else if (!navigator.onLine || /fetch|network/i.test(String(e?.message))) {
          write('stderr', 'pip needs an internet connection to download packages.\n');
        }
        return 1;
      }
    });
  },
  async loadPackages(names: string[]) {
    await py.loadPackage(names);
  },

  /* ---- IntelliSense ---- */
  complete: (src: string, line: number, col: number, path?: string, nb?: string) => JSON.parse(kernel.complete(src, line, col, path ?? null, nb ?? null)),
  completionDoc: (i: number) => JSON.parse(kernel.completion_doc(i)),
  hover: (src: string, line: number, col: number, path?: string, nb?: string) => JSON.parse(kernel.hover(src, line, col, path ?? null, nb ?? null)),
  signatures: (src: string, line: number, col: number, path?: string, nb?: string) => JSON.parse(kernel.signatures(src, line, col, path ?? null, nb ?? null)),
  definition: (src: string, line: number, col: number, path?: string, nb?: string) => JSON.parse(kernel.definition(src, line, col, path ?? null, nb ?? null)),
  async ensureJedi() {
    await py.loadPackage('jedi', { messageCallback: () => {}, errorCallback: (m: string) => console.warn(m) });
  },
};

/** Pyodide's file-system errors are plain objects with an errno; make them readable. */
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
  if (m.type === 'input-reply') {
    const w = inputWaits.get(m.id);
    inputWaits.delete(m.id);
    w?.(m.text);
    return;
  }
  if (m.type !== 'call') return;
  try {
    if (m.method !== 'init') await ready;
    let value = await handlers[m.method](...m.args);
    if (value && typeof value === 'object' && typeof value.toJs === 'function') value = value.toJs();
    post({ type: 'result', id: m.id, value }, value instanceof Uint8Array ? [value.buffer] : []);
  } catch (err: any) {
    flushStreams();
    post({ type: 'result', id: m.id, error: describeError(err) });
  }
};
