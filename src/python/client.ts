// Main-thread side of the Python engine: starts the worker, answers its
// requests for files and input, and exposes a typed API.
import PythonWorker from './worker.ts?worker&inline';
import { getAsset, lock } from '../lib/assets';
import { files } from 'virtual:pycode-assets';

export type PyEvent =
  | { event: 'stream'; data: { target: string; name: 'stdout' | 'stderr'; text: string } }
  | { event: 'display' | 'result'; data: { target: string; data: Record<string, string> } }
  | { event: 'error'; data: { target: string; ename: string; evalue: string } }
  | { event: 'input'; data: { target: string; id: number; prompt: string } }
  | { event: 'busy'; data: { target: string; busy: boolean } }
  | { event: 'status'; data: { text: string } };

type Listener = (e: PyEvent) => void;

export interface FileEntry {
  name: string;
  dir: boolean;
  size: number;
  mtime: number;
}

export class PythonEngine {
  private worker!: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  private listeners = new Set<Listener>();
  private interrupt: Int32Array | null = null;
  private stdin: Int32Array | null = null;
  ready!: Promise<{ python: string; stackSwitching: boolean }>;
  /** Ctrl+C can stop code cleanly only on cross-origin-isolated pages. */
  canInterrupt = false;

  constructor() {
    this.start();
  }

  private start() {
    this.worker = new PythonWorker();
    this.worker.onmessage = (e) => this.onMessage(e.data);
    const shared = typeof SharedArrayBuffer !== 'undefined' && (self as any).crossOriginIsolated;
    let interrupt: SharedArrayBuffer | undefined, stdin: SharedArrayBuffer | undefined;
    if (shared) {
      interrupt = new SharedArrayBuffer(4);
      stdin = new SharedArrayBuffer(8 + 64 * 1024);
      this.interrupt = new Int32Array(interrupt);
      this.stdin = new Int32Array(stdin);
    }
    this.canInterrupt = !!shared;
    // Package files that ship inside pycode (so `pip list` can show them before they're imported).
    const bundled = Object.keys(files).filter((f) => f.startsWith('pkg/')).map((f) => f.slice(4));
    this.ready = this.call('init', { lock, bundled, interrupt, stdin });
  }

  on(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private async onMessage(m: any) {
    if (m.type === 'result') {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p?.reject(new Error(m.error));
      else p?.resolve(m.value);
    } else if (m.type === 'event') {
      for (const l of this.listeners) l({ event: m.event, data: m.data } as PyEvent);
    } else if (m.type === 'asset') {
      try {
        const bytes = await getAsset(m.name);
        this.worker.postMessage({ type: 'asset-reply', id: m.id, bytes });
      } catch (err: any) {
        this.worker.postMessage({ type: 'asset-reply', id: m.id, error: String(err?.message ?? err) });
      }
    }
  }

  call<T = any>(method: string, ...args: unknown[]): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'call', id, method, args });
    });
  }

  /** Answers a pending input() request (null = Ctrl+D / cancelled). */
  sendInput(id: number, text: string | null) {
    if (id === -1 && this.stdin) {
      if (text === null) Atomics.store(this.stdin, 0, 2);
      else {
        const bytes = new TextEncoder().encode(text);
        new Uint8Array(this.stdin.buffer, 8, bytes.length).set(bytes);
        Atomics.store(this.stdin, 1, bytes.length);
        Atomics.store(this.stdin, 0, 1);
      }
      Atomics.notify(this.stdin, 0);
      return;
    }
    this.worker.postMessage({ type: 'input-reply', id, text });
  }

  /** Ctrl+C: KeyboardInterrupt if possible, otherwise restart Python. */
  async stop(): Promise<'interrupted' | 'restarted'> {
    if (this.interrupt) {
      Atomics.store(this.interrupt, 0, 2);
      return 'interrupted';
    }
    await this.restart();
    return 'restarted';
  }

  /** Throws Python away and starts a fresh one. Saved files are kept. */
  async restart() {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('Python was restarted.'));
    this.pending.clear();
    this.start();
    for (const l of this.listeners) l({ event: 'busy', data: { target: '*', busy: false } });
    await this.ready;
  }
}

export const python = new PythonEngine();
