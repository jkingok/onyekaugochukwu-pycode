<script lang="ts">
  import { dotnet } from '../dotnet/client';
  import { app, relPath } from '../state.svelte';
  import CodeEditor from './CodeEditor.svelte';

  let { path, kind }: { path: string; kind: 'image' | 'csv' } = $props();

  let url = $state('');
  let rows = $state<string[][]>([]);
  let total = $state(0);
  let asText = $state(false);

  function parseCsv(text: string, limit: number): { rows: string[][]; total: number } {
    const out: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let q = false;
    let lines = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') (cell += '"'), i++;
          else q = false;
        } else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') (row.push(cell), (cell = ''));
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell);
        cell = '';
        if (out.length < limit) out.push(row);
        lines++;
        row = [];
      } else cell += ch;
    }
    if (cell || row.length) {
      row.push(cell);
      if (out.length < limit) out.push(row);
      lines++;
    }
    return { rows: out, total: lines };
  }

  $effect(() => {
    app.fileChanged;
    if (kind === 'image') {
      dotnet.call('read', path, true).then((b: Uint8Array) => {
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(new Blob([b as BlobPart], { type: path.endsWith('.svg') ? 'image/svg+xml' : 'image/png' }));
      });
    } else if (!asText) {
      dotnet.call('read', path).then((t: string) => {
        const r = parseCsv(t, 1001);
        rows = r.rows;
        total = r.total;
      });
    }
  });
</script>

{#if kind === 'image'}
  <div class="image">{#if url}<img src={url} alt={relPath(path)} />{/if}</div>
{:else if asText}
  <div class="wrap">
    <div class="bar"><span>{relPath(path)}</span><button class="btn ghost small" onclick={() => (asText = false)}>Show as table</button></div>
    <div class="fill"><CodeEditor {path} /></div>
  </div>
{:else}
  <div class="wrap">
    <div class="bar">
      <span>{relPath(path)} · {Math.max(0, total - 1).toLocaleString()} rows{total > 1001 ? ' (showing the first 1,000)' : ''}</span>
      <button class="btn ghost small" onclick={() => (asText = true)}>Edit as text</button>
    </div>
    <div class="table">
      <table>
        {#if rows.length}<thead><tr><th>#</th>{#each rows[0] as h}<th>{h}</th>{/each}</tr></thead>{/if}
        <tbody>
          {#each rows.slice(1) as r, i}
            <tr><td class="n">{i + 1}</td>{#each r as c}<td>{c}</td>{/each}</tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{/if}

<style>
  .image {
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: auto;
    background: repeating-conic-gradient(var(--row-alt) 0% 25%, transparent 0% 50%) 50% / 20px 20px;
  }
  .image img {
    max-width: 95%;
    max-height: 95%;
  }
  .wrap {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .fill {
    flex: 1;
    min-height: 0;
  }
  .bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 4px 10px;
    min-height: 34px;
    border-bottom: 1px solid var(--border);
    font-size: 12.5px;
    color: var(--text-dim);
  }
  .table {
    flex: 1;
    overflow: auto;
  }
  table {
    border-collapse: collapse;
    font-family: var(--mono);
    font-size: 12.5px;
  }
  th {
    position: sticky;
    top: 0;
    background: var(--panel);
    text-align: left;
    padding: 6px 12px;
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
  }
  td {
    padding: 4px 12px;
    border-bottom: 1px solid var(--grid-line);
    white-space: nowrap;
  }
  tr:nth-child(odd) td {
    background: var(--row-alt);
  }
  .n {
    color: var(--text-faint);
    text-align: right;
  }
</style>
