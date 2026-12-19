import { python, type FileEntry, type PyEvent } from './python/client';
import { editorState, type Problem } from './editor/setup';
import { sampleFiles } from './sample/sample';

export const ROOT = '/workspace';

export type TabKind = 'code' | 'notebook' | 'image' | 'csv';

export interface Tab {
  path: string;
  kind: TabKind;
  dirty: boolean;
}

export interface Settings {
  theme: 'dark' | 'light';
  fontSize: number;
  autoSave: boolean;
  formatOnSave: boolean;
}

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

export interface Prompt {
  title: string;
  value: string;
  ok: string;
  resolve: (v: string | null) => void;
}

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem('pycode:' + key);
    if (!v) return fallback;
    const parsed = JSON.parse(v);
    return Array.isArray(fallback) ? parsed : { ...fallback, ...parsed };
  } catch {
    return fallback;
  }
}
function save(key: string, v: unknown) {
  try {
    localStorage.setItem('pycode:' + key, JSON.stringify(v));
    if (key !== 'backup') app.markBackupChanged();
  } catch {}
}

export function kindOf(path: string): TabKind {
  if (/\.ipynb$/i.test(path)) return 'notebook';
  if (/\.(png|jpe?g|gif|svg|webp)$/i.test(path)) return 'image';
  if (/\.csv$/i.test(path)) return 'csv';
  return 'code';
}

export const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
export const dirName = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/';
export const relPath = (p: string) => (p === ROOT ? '~' : p.startsWith(ROOT + '/') ? p.slice(ROOT.length + 1) : p);

class AppState {
  status = $state<'starting' | 'ready' | 'error'>('starting');
  statusText = $state('Starting Python…');
  pythonVersion = $state('');
  stackSwitchingSupported = $state<boolean | null>(null);
  busy = $state(false);
  busyTarget = $state('');
  tree = $state<Record<string, FileEntry[]>>({});
  expanded = $state<Record<string, boolean>>({ [ROOT]: true });
  tabs = $state<Tab[]>([]);
  active = $state<string | null>(null);
  sideOpen = $state(true);
  side = $state<'explorer' | 'git' | 'help'>('explorer');
  /** Bumped whenever files or Git state may have changed, so the Source Control view refreshes. */
  gitVersion = $state(0);
  panelOpen = $state(true);
  panel = $state<'terminal' | 'plots' | 'variables' | 'problems'>('terminal');
  settings = $state<Settings>(load('settings', { theme: 'dark', fontSize: 14, autoSave: true, formatOnSave: false }));
  problems = $state<Record<string, Problem[]>>({});
  toasts = $state<Toast[]>([]);
  prompt = $state<Prompt | null>(null);
  cursor = $state({ line: 1, column: 1 });
  /** Last notebook that was active, for the Variables panel. */
  notebook = $state<string | null>(null);
  variablesVersion = $state(0);
  backup = $state(load<BackupStatus>('backup', { changedAt: null, changeCount: 0 }));
  backupDownloading = $state(false);
  backupRestoring = $state(false);

  private toastId = 0;

  get activeTab() {
    return this.tabs.find((t) => t.path === this.active);
  }

  async start() {
    python.on((e) => this.onEvent(e));
    try {
      const info = await python.ready;
      this.pythonVersion = info.python;
      this.stackSwitchingSupported = info.stackSwitching;
      this.status = 'ready';
      this.statusText = 'Ready';
    } catch (e: any) {
      this.status = 'error';
      this.statusText = `Python failed to start: ${e?.message ?? e}`;
      return;
    }
    const top = await this.refresh(ROOT);
    if (!top.length && !localStorage.getItem('pycode:seeded')) {
      for (const [rel, content] of Object.entries(sampleFiles())) await python.call('write', `${ROOT}/${rel}`, content);
      localStorage.setItem('pycode:seeded', '1');
      await this.refresh(ROOT);
    }
    const ws = load<{ tabs: string[]; active: string | null }>('workspace', { tabs: [], active: null });
    for (const p of ws.tabs) if (await python.call('exists', p)) this.tabs.push({ path: p, kind: kindOf(p), dirty: false });
    this.active = this.tabs.some((t) => t.path === ws.active) ? ws.active : (this.tabs[0]?.path ?? null);
    for (const t of this.tabs) this.expandTo(t.path);
  }

  private onEvent(e: PyEvent) {
    if (e.event === 'busy') {
      this.busy = e.data.busy;
      this.busyTarget = e.data.busy ? e.data.target : '';
      editorState.busy = e.data.busy;
      this.statusText = e.data.busy ? 'Running…' : 'Ready';
      if (!e.data.busy) {
        // Code may have created or changed files.
        this.refreshAll();
        this.variablesVersion++;
        if (e.data.target !== '*') this.markBackupChanged();
      }
    } else if (e.event === 'status') {
      this.statusText = e.data.text;
    }
  }

  async restoreBackup(file: File) {
    if (this.busy || this.backupDownloading || this.backupRestoring) return;
    this.backupRestoring = true;
    try {
      const entries: FileEntry[] = await python.call('list', ROOT);
      if (entries.length && !window.confirm('Restoring this backup will replace all files in your current workspace and all saved pycode browser data. This cannot be undone. Continue?')) return;

      const stateText: string = await python.call('restoreZip', new Uint8Array(await file.arrayBuffer()));
      const state: unknown = JSON.parse(stateText);
      if (!Array.isArray(state) || state.some((entry) =>
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== 'string' ||
        !entry[0].startsWith('pycode:') ||
        entry[0] === 'pycode:backup' ||
        (entry[1] !== null && typeof entry[1] !== 'string'),
      )) {
        throw new Error('The backup contains invalid pycode browser data.');
      }

      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('pycode:')) localStorage.removeItem(key);
      }
      for (const [key, value] of state as [string, string | null][]) {
        if (value !== null) localStorage.setItem(key, value);
      }
      this.backup = { changedAt: null, changeCount: 0 };
      this.persistBackup();
      this.toast('success', 'Backup restored. Reloading pycode…');
      window.setTimeout(() => window.location.reload(), 800);
    } catch (e: any) {
      this.toast('error', `Backup restore failed: ${e?.message ?? e}`);
    } finally {
      this.backupRestoring = false;
    }
  }

  /* ---------------- files ---------------- */

  async refresh(dir: string): Promise<FileEntry[]> {
    try {
      const list: FileEntry[] = await python.call('list', dir);
      list.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
      this.tree[dir] = list;
      return list;
    } catch {
      delete this.tree[dir];
      return [];
    }
  }

  async refreshAll() {
    for (const dir of Object.keys(this.tree)) await this.refresh(dir);
    this.fileChanged++;
    this.gitVersion++;
  }

  /** Bumped when files may have changed on disk, so open editors can reload. */
  fileChanged = $state(0);

  expandTo(path: string) {
    let d = dirName(path);
    while (d.startsWith(ROOT)) {
      this.expanded[d] = true;
      if (!this.tree[d]) this.refresh(d);
      d = dirName(d);
    }
  }

  async toggleDir(path: string) {
    this.expanded[path] = !this.expanded[path];
    if (this.expanded[path]) await this.refresh(path);
  }

  open(path: string) {
    if (!this.tabs.some((t) => t.path === path)) this.tabs.push({ path, kind: kindOf(path), dirty: false });
    this.active = path;
    if (kindOf(path) === 'notebook') this.notebook = path;
    this.expandTo(path);
    this.persistTabs();
  }

  close(path: string) {
    const tab = this.tabs.find((t) => t.path === path);
    if (tab?.dirty && !window.confirm(`${baseName(path)} has unsaved changes. Close it anyway?`)) return;
    const i = this.tabs.findIndex((t) => t.path === path);
    this.tabs.splice(i, 1);
    if (this.active === path) this.active = this.tabs[Math.min(i, this.tabs.length - 1)]?.path ?? null;
    closeListeners.forEach((fn) => fn(path));
    this.persistTabs();
  }

  persistTabs() {
    save('workspace', { tabs: this.tabs.map((t) => t.path), active: this.active });
  }

  setDirty(path: string, dirty: boolean) {
    const t = this.tabs.find((x) => x.path === path);
    if (t && t.dirty !== dirty) t.dirty = dirty;
  }

  async writeFile(path: string, content: string | Uint8Array) {
    await python.call('write', path, content);
    this.markBackupChanged();
    this.setDirty(path, false);
    await this.refresh(dirName(path));
  }

  async ask(title: string, value = '', ok = 'OK'): Promise<string | null> {
    return new Promise((resolve) => (this.prompt = { title, value, ok, resolve }));
  }

  async newFile(dir = ROOT, suggested = 'untitled.py') {
    const name = await this.ask(`New file in ${relPath(dir)}`, suggested, 'Create');
    if (!name) return;
    const path = `${dir}/${name.replace(/^\/+/, '')}`;
    if (await python.call('exists', path)) return this.toast('error', `${name} already exists.`);
    const content = /\.ipynb$/i.test(name) ? EMPTY_NOTEBOOK : '';
    await this.writeFile(path, content);
    this.expanded[dir] = true;
    this.open(path);
  }

  async newFolder(dir = ROOT) {
    const name = await this.ask(`New folder in ${relPath(dir)}`, 'new_folder', 'Create');
    if (!name) return;
    await python.call('mkdir', `${dir}/${name}`);
    this.markBackupChanged();
    this.expanded[dir] = true;
    await this.refresh(dir);
  }

  async rename(path: string) {
    const name = await this.ask(`Rename ${baseName(path)}`, baseName(path), 'Rename');
    if (!name || name === baseName(path)) return;
    const to = `${dirName(path)}/${name}`;
    if (await python.call('exists', to)) return this.toast('error', `${name} already exists.`);
    await python.call('rename', path, to);
    this.markBackupChanged();
    for (const t of this.tabs) {
      if (t.path === path || t.path.startsWith(path + '/')) {
        const old = t.path;
        t.path = to + t.path.slice(path.length);
        t.kind = kindOf(t.path);
        renameListeners.forEach((fn) => fn(old, t.path));
        if (this.active === old) this.active = t.path;
      }
    }
    await this.refresh(dirName(path));
    this.persistTabs();
  }

  async remove(path: string) {
    if (!window.confirm(`Delete ${relPath(path)}? This can't be undone.`)) return;
    for (const t of [...this.tabs]) if (t.path === path || t.path.startsWith(path + '/')) {
      t.dirty = false;
      this.close(t.path);
    }
    await python.call('remove', path);
    this.markBackupChanged();
    await this.refresh(dirName(path));
  }

  async upload(files: File[], dir = ROOT) {
    for (const f of files) {
      await python.call('write', `${dir}/${f.name}`, new Uint8Array(await f.arrayBuffer()));
    }
    if (files.length) this.markBackupChanged();
    this.expanded[dir] = true;
    await this.refresh(dir);
    this.toast('success', `Uploaded ${files.length === 1 ? files[0].name : `${files.length} files`} to ${relPath(dir)}.`);
  }

  async download(path: string) {
    const bytes: Uint8Array = await python.call('read', path, true);
    const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
    const a = document.createElement('a');
    a.href = url;
    a.download = baseName(path);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async downloadAll() {
    if (this.busy || this.backupDownloading) return;
    this.backupDownloading = true;
    const changeCount = this.backup.changeCount;
    try {
      const state = Object.keys(localStorage)
        .filter((key) => key.startsWith('pycode:') && key !== 'pycode:backup')
        .sort()
        .map((key) => [key, localStorage.getItem(key)]);
      const bytes: Uint8Array = await python.call('exportZip', JSON.stringify(state));
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/zip' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `pycode-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      this.clearBackup(changeCount);
      this.toast('success', 'Downloaded a backup of your project files and pycode browser data.');
    } catch (e: any) {
      this.toast('error', `Backup download failed: ${e?.message ?? e}`);
    } finally {
      this.backupDownloading = false;
    }
  }

  syncBackup(value: string | null) {
    try {
      const backup: BackupStatus = JSON.parse(value ?? '');
      if ((backup.changedAt === null || typeof backup.changedAt === 'number') && Number.isInteger(backup.changeCount) && backup.changeCount >= 0) {
        this.backup = backup;
        return;
      }
    } catch {}
    this.markBackupChanged();
  }

  markBackupChanged() {
    this.gitVersion++;
    this.backup = {
      changedAt: this.backup.changedAt ?? Date.now(),
      changeCount: this.backup.changeCount + 1,
    };
    this.persistBackup();
  }

  clearBackup(expectedChangeCount: number) {
    if (this.backup.changeCount !== expectedChangeCount) return;
    this.backup = { changedAt: null, changeCount: 0 };
    this.persistBackup();
  }

  private persistBackup() {
    try {
      localStorage.setItem('pycode:backup', JSON.stringify(this.backup));
    } catch {}
  }

  saveSettings() {
    save('settings', this.settings);
  }

  toast(kind: Toast['kind'], text: string) {
    const id = ++this.toastId;
    this.toasts.push({ id, kind, text });
    if (this.toasts.length > 3) this.toasts.splice(0, this.toasts.length - 3);
    setTimeout(() => this.dismiss(id), kind === 'error' ? 8000 : 4500);
  }

  dismiss(id: number) {
    const i = this.toasts.findIndex((t) => t.id === id);
    if (i >= 0) this.toasts.splice(i, 1);
  }
}

interface BackupStatus {
  changedAt: number | null;
  changeCount: number;
}

export const closeListeners = new Set<(path: string) => void>();
export const renameListeners = new Set<(from: string, to: string) => void>();

export const EMPTY_NOTEBOOK = JSON.stringify(
  {
    cells: [{ cell_type: 'code', id: 'cell1', metadata: {}, source: [], execution_count: null, outputs: [] }],
    metadata: { kernelspec: { name: 'python3', display_name: 'Python 3 (pycode)', language: 'python' }, language_info: { name: 'python' } },
    nbformat: 4,
    nbformat_minor: 5,
  },
  null,
  1,
);

export const app = new AppState();
