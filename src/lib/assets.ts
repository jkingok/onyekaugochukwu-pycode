// Engine files (.NET runtime, libraries, Roslyn): fetched from the hosted
// site, or unpacked from base64 inside the single-file build.
import { files } from 'virtual:csharpcode-assets';

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const cache = new Map<string, Promise<Uint8Array>>();

export function hasAsset(name: string) {
  return name in files;
}

export function getAsset(name: string): Promise<Uint8Array> {
  if (!cache.has(name)) {
    const p = (async () => {
      const f = (files as Record<string, { gz: boolean; url?: string; load?: () => Promise<string> }>)[name];
      if (!f) throw new Error(`Missing file ${name}`);
      let bytes: Uint8Array;
      if (f.load) bytes = fromBase64(await f.load());
      else {
        const r = await fetch(new URL(f.url!, document.baseURI));
        if (!r.ok) throw new Error(`Could not load ${name} (${r.status})`);
        bytes = new Uint8Array(await r.arrayBuffer());
      }
      return f.gz ? gunzip(bytes) : bytes;
    })();
    p.catch(() => cache.delete(name));
    cache.set(name, p);
  }
  return cache.get(name)!;
}
