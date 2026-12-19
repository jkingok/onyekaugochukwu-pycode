import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, relative, resolve } from 'node:path';

/**
 * Engine files: .NET's WebAssembly runtime, its libraries and Roslyn, from
 * vendor/dotnet (see scripts/build-dotnet.mjs).
 *  - web build:    emitted under net/ and fetched when needed
 *  - single build: embedded as base64 so csharpcode.html is self-contained
 * Everything is gzip-compressed and unpacked in the browser.
 */
const DOTNET = 'vendor/dotnet';

function assetList() {
  const out: Record<string, { path: string; gz: boolean }> = {};
  if (!existsSync(DOTNET)) {
    console.warn('\n  vendor/dotnet is missing: run "npm run build-dotnet" first (needs the .NET 10 SDK).\n');
    return out;
  }
  for (const f of readdirSync(DOTNET).sort()) out[`dotnet/${f}`] = { path: `${DOTNET}/${f}`, gz: true };
  return out;
}

const VIRTUAL = 'virtual:csharpcode-assets';
const PART = 'virtual:csharpcode-asset/';

function engineAssets(single: boolean): Plugin {
  const list = assetList();
  const cache = new Map<string, Buffer>();
  const bytes = (name: string) => {
    if (!cache.has(name)) {
      const raw = readFileSync(resolve(list[name].path));
      cache.set(name, list[name].gz ? gzipSync(raw, { level: 9 }) : raw);
    }
    return cache.get(name)!;
  };
  const urlOf = (name: string) => `net/${name}${list[name].gz ? '.gz' : ''}`;
  return {
    name: 'csharpcode-engine-assets',
    resolveId(id) {
      if (id === VIRTUAL || id.startsWith(PART)) return '\0' + id;
    },
    load(id) {
      if (id === '\0' + VIRTUAL) {
        const entries = Object.keys(list).map((name) => {
          const gz = list[name].gz;
          return single
            ? `${JSON.stringify(name)}: { gz: ${gz}, load: () => import(${JSON.stringify(PART + encodeURIComponent(name) + '.b64')}).then((m) => m.default) }`
            : `${JSON.stringify(name)}: { gz: ${gz}, url: ${JSON.stringify(urlOf(name))} }`;
        });
        return `export const files = {\n${entries.join(',\n')}\n};`;
      }
      if (id.startsWith('\0' + PART)) {
        const name = decodeURIComponent(id.slice(PART.length + 1).replace(/\.b64$/, ''));
        return `export default ${JSON.stringify(bytes(name).toString('base64'))};`;
      }
    },
    generateBundle() {
      if (single) return;
      for (const name of Object.keys(list)) this.emitFile({ type: 'asset', fileName: urlOf(name), source: bytes(name) });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\//, '');
        const name = Object.keys(list).find((n) => urlOf(n) === path);
        if (!name) return next();
        res.setHeader('Content-Type', 'application/octet-stream');
        res.end(bytes(name));
      });
    },
  };
}

/**
 * The XAML preview (OpenSilver, see xaml/): copied as is to xaml/ in the web
 * build and served from vendor/xaml by the dev server. The single file leaves it out.
 */
const XAML = 'vendor/xaml';
function xamlPreview(): Plugin {
  const files = (dir: string): string[] =>
    !existsSync(dir) ? [] : readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
  return {
    name: 'csharpcode-xaml-preview',
    generateBundle() {
      for (const f of files(XAML)) this.emitFile({ type: 'asset', fileName: 'xaml/' + relative(XAML, f).replace(/\\/g, '/'), source: readFileSync(f) });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        let path = decodeURIComponent((req.url ?? '').split('?')[0]);
        if (!path.startsWith('/xaml/')) return next();
        if (path.endsWith('/')) path += 'index.html';
        const file = join(XAML, path.slice('/xaml/'.length));
        if (!existsSync(file) || !statSync(file).isFile()) return next();
        const types: Record<string, string> = { html: 'text/html', js: 'text/javascript', css: 'text/css', wasm: 'application/wasm', json: 'application/json' };
        res.setHeader('Content-Type', types[file.split('.').pop()!] ?? 'application/octet-stream');
        res.end(readFileSync(file));
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const single = mode === 'single';
  return {
    base: './',
    plugins: [svelte(), engineAssets(single), ...(single ? [] : [xamlPreview()]), ...(single ? [viteSingleFile({ removeViteModuleLoader: true })] : [])],
    // Classic workers: Chrome refuses module workers on pages opened from disk.
    worker: { format: 'iife', rollupOptions: { output: { codeSplitting: false } } },
    build: {
      outDir: single ? 'dist-single' : 'dist',
      target: 'es2022',
      chunkSizeWarningLimit: 8000,
      assetsInlineLimit: single ? 100_000_000 : 4096,
    },
    // The dev server: cross-origin isolation, so Console.ReadLine works in `npm run dev` too.
    server: { headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' } },
  };
});
