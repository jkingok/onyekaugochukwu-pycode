<script lang="ts">
  import { app, relPath } from '../state.svelte';
  import { revealers } from '../editor/models';
  import Icon from './Icon.svelte';

  /* ---- problems (errors and warnings from the C# compiler) ---- */
  const problems = $derived(
    Object.entries(app.problems)
      .filter(([p]) => app.tabs.some((t) => t.path === p))
      .flatMap(([path, list]) => list.map((pr) => ({ ...pr, path }))),
  );
  function go(path: string, line: number, column: number) {
    app.open(path);
    setTimeout(() => revealers.get(path)?.(line, column), 100);
  }
</script>

<div class="pane">
  {#if !problems.length}
    <p class="empty">No problems found in open files.</p>
  {:else}
    {#each problems as p}
      <button class="problem" onclick={() => go(p.path, p.line, p.column)}>
        <span class="sev {p.severity}"><Icon name={p.severity === 'error' ? 'x' : 'warning'} size={13} /></span>
        <span class="msg">{p.message}</span>
        <span class="where">{relPath(p.path)} [{p.line}, {p.column}] · {p.code}</span>
      </button>
    {/each}
  {/if}
</div>

<style>
  .pane {
    height: 100%;
    overflow: auto;
    padding: 4px 12px;
  }
  .empty {
    color: var(--text-dim);
    font-size: 13px;
  }
  .problem {
    display: flex;
    gap: 8px;
    align-items: center;
    width: 100%;
    background: none;
    border: none;
    color: var(--text);
    text-align: left;
    padding: 4px 4px;
    font: inherit;
    font-size: 13px;
    cursor: pointer;
    border-radius: 4px;
  }
  .problem:hover {
    background: var(--row-hover);
  }
  .sev.error {
    color: var(--danger);
  }
  .sev.warning {
    color: #e5b450;
  }
  .sev {
    display: inline-flex;
  }
  .where {
    color: var(--text-faint);
    font-size: 12px;
    white-space: nowrap;
  }
  .msg {
    flex: 0 1 auto;
  }
</style>
