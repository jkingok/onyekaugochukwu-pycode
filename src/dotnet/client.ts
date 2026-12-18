// Main-thread side of the C# engine: starts the worker, answers its requests
// for engine files and console input, and exposes a typed API.
import EngineWorker from './worker.ts?worker&inline';
import { getAsset } from '../lib/assets';
import { files } from 'virtual:csharpcode-assets';

export type EngineEvent =
  | { event: 'stream'; data: { target: string; name: 'stdout' | 'stderr'; text: string } }
  | { event: 'input'; data: { target: string; kind: 'line' | 'key' | 'cursor' | 'size'; arg: string | null } }
  | { event: 'busy'; data: { target: string; busy: boolean } }
  | { event: 'status'; data: { text: string } };

type Listener = (e: EngineEvent) => void;

export interface FileEntry {
  name: string;
  dir: boolean;
  size: number;
  mtime: number;
}

export interface EngineInfo {
  dotnet: string;
  csharp: string;
  roslyn: string;
}

const KEY_RING = 4096;

export class DotnetEngine {
  private worker!: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  private listeners = new Set<Listener>();
  private reply: Int32Array | null = null;
  private keys: Int32Array | null = null;
  private interrupt: Int32Array | null = null;
  private busyCount = 0;
  ready!: Promise<EngineInfo>;
  /** Console input (ReadLine, ReadKey) works only on cross-origin-isolated pages. */
  canInput = false;

  constructor() {
    this.start();
  }

  private start() {
    this.worker = new EngineWorker();
    this.worker.onmessage = (e) => this.onMessage(e.data);
    this.worker.onerror = (e) => console.error('csharpcode engine:', e.message);
    const shared = typeof SharedArrayBuffer !== 'undefined' && (self as any).crossOriginIsolated;
    let reply: SharedArrayBuffer | undefined, keys: SharedArrayBuffer | undefined, interrupt: SharedArrayBuffer | undefined;
    if (shared) {
      reply = new SharedArrayBuffer(8 + 64 * 1024);
      keys = new SharedArrayBuffer(4 * (2 + KEY_RING));
      interrupt = new SharedArrayBuffer(8);
      this.reply = new Int32Array(reply);
      this.keys = new Int32Array(keys);
      this.interrupt = new Int32Array(interrupt);
    }
    this.canInput = !!shared;
    this.busyCount = 0;
    const boot = { files: Object.keys(files).filter((f) => f.startsWith('dotnet/')).map((f) => f.slice(7)) };
    this.ready = this.call('init', { boot, reply, keys, interrupt });
  }

  on(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: EngineEvent) {
    for (const l of this.listeners) l(e);
  }

  private async onMessage(m: any) {
    if (m.type === 'result') {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p?.reject(new Error(m.error));
      else p?.resolve(m.value);
    } else if (m.type === 'event') {
      if (m.event === 'busy') this.busyCount += m.data.busy ? 1 : -1;
      this.emit({ event: m.event, data: m.data } as EngineEvent);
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

  /** Answers the program's pending request (a line, a key…); null = end of input (Ctrl+D). */
  sendReply(text: string | null) {
    if (!this.reply) return;
    if (text === null) Atomics.store(this.reply, 0, 2);
    else {
      const bytes = new TextEncoder().encode(text).slice(0, 64 * 1024);
      new Uint8Array(this.reply.buffer, 8, bytes.length).set(bytes);
      Atomics.store(this.reply, 1, bytes.length);
      Atomics.store(this.reply, 0, 1);
    }
    Atomics.notify(this.reply, 0);
  }

  /** A key pressed while a program runs, for Console.KeyAvailable / ReadKey. */
  pushKey(data: string) {
    const k = this.keys;
    if (!k) return;
    let head = Atomics.load(k, 0);
    const tail = Atomics.load(k, 1);
    const free = (tail - head - 1 + KEY_RING) % KEY_RING;
    if (data.length + 1 > free) return; // typing far ahead of the program: drop
    for (const ch of data + '\0') {
      k[2 + head] = ch.charCodeAt(0);
      head = (head + 1) % KEY_RING;
    }
    Atomics.store(k, 0, head);
  }

  /** The terminal has shown this much program output (flow control). */
  ack(chars: number) {
    if (this.interrupt) {
      Atomics.sub(this.interrupt, 1, chars);
      Atomics.notify(this.interrupt, 1);
    }
  }

  /** Ctrl+C: stops the program cleanly if it prints or waits for input, otherwise restarts .NET. */
  async stop(): Promise<'interrupted' | 'restarted'> {
    if (this.interrupt && this.reply) {
      Atomics.store(this.interrupt, 0, 1);
      Atomics.store(this.reply, 0, 3);
      Atomics.notify(this.reply, 0);
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 50));
        if (this.busyCount <= 0) return 'interrupted';
      }
    }
    await this.restart();
    return 'restarted';
  }

  /** Throws the engine away and starts a fresh one. Saved files are kept. */
  async restart() {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(Object.assign(new Error('C# was restarted.'), { restarted: true }));
    this.pending.clear();
    this.start();
    this.emit({ event: 'busy', data: { target: '*', busy: false } });
    await this.ready;
  }
}

export const dotnet = new DotnetEngine();
