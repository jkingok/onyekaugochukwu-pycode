<script lang="ts">
  // Source Control, laid out like VS Code's. Every button runs the matching
  // `git` command in the terminal, so students see (and learn) the command.
  import Icon from './Icon.svelte';
  import { app, ROOT, relPath } from '../state.svelte';
  import { python } from '../python/client';
  import { terminal } from '../terminal/instance';
  import type { RepoStatus, RepoChange } from '../git/git';

  let repos = $state<string[]>([]);
  let repo = $state<string | null>(null);
  let st = $state<RepoStatus | null>(null);
  let loading = $state(true);
  let message = $state('');
  let running = $state(false);
  let open = $state({ conflicts: true, staged: true, changes: true, graph: true });
  let branchMenu = $state(false);

  const tilde = (p: string) => (p === ROOT ? '~' : '~/' + relPath(p));
  const label = (p: string) => (p === ROOT ? 'workspace (~)' : relPath(p));

  async function load() {
    try {
      repos = await python.call('gitRepos');
      if (!repo || !repos.includes(repo)) repo = repos[0] ?? null;
      st = repo ? await python.call('gitStatus', repo) : null;
    } catch (e) {
      st = null;
    } finally {
      loading = false;
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    app.gitVersion;
    repo;
    if (app.status !== 'ready') return;
    clearTimeout(timer);
    timer = setTimeout(load, 150);
  });

  const quote = (a: string) => (/^[\w./~:@^=+-]+$/.test(a) ? a : a.includes('"') ? `'${a.replace(/'/g, '')}'` : `"${a}"`);

  /** Types a git command into the terminal and runs it there. */
  async function git(dir: string | null, ...args: string[]): Promise<number | null> {
    if (!terminal.shell || !app.panelOpen) {
      app.panelOpen = true;
      app.panel = 'terminal';
      for (let i = 0; i < 60 && !terminal.shell; i++) await new Promise((r) => setTimeout(r, 50));
    }
    app.panel = 'terminal';
    const shell = terminal.shell;
    if (!shell) return null;
    const inRepo = dir && (shell.cwd === dir || shell.cwd.startsWith(dir + '/'));
    const prefix = dir && !inRepo ? `-C ${quote(tilde(dir))} ` : '';
    // Paths are repository-relative; from a subfolder, make them absolute (~/...).
    const fix = (a: string) => (dir && inRepo && shell.cwd !== dir && a.startsWith('\0') ? tilde(`${dir}/${a.slice(1)}`) : a.replace(/^\0/, ''));
    running = true;
    try {
      return await shell.run(`git ${prefix}${args.map(fix).map(quote).join(' ')}`);
    } finally {
      running = false;
      await load();
    }
  }
  /** Marks a repository-relative path argument. */
  const P = (path: string) => '\0' + path;

  async function initRepo() {
    await git(null, 'init', '~');
  }

  async function cloneRepo() {
    const from = await app.ask('Clone from (a folder in your browser, e.g. ~/.remotes/class.git)', '~/.remotes/', 'Clone');
    if (!from) return;
    const name = from.replace(/\/+$/, '').split('/').pop()!.replace(/\.git$/, '');
    const into = await app.ask('Clone into folder', `~/${name}`, 'Clone');
    if (!into) return;
    await git(null, 'clone', from, into);
    await app.refreshAll();
  }

  async function commit() {
    if (!st || !repo) return;
    let msg = message.trim();
    if (!msg && st.merging) msg = '';
    if (!msg && !st.merging) {
      app.toast('info', 'Type a commit message first.');
      return;
    }
    // Like VS Code's "smart commit": with nothing staged, commit every change.
    if (!st.staged.length && !st.merging) {
      if (!st.changes.length) {
        app.toast('info', 'There are no changes to commit.');
        return;
      }
      if ((await git(repo, 'add', '-A')) !== 0) return;
    }
    const code = msg ? await git(repo, 'commit', '-m', msg) : await git(repo, 'commit');
    if (code === 0) message = '';
  }

  async function discard(c: RepoChange) {
    if (!repo) return;
    if (c.kind === 'U') {
      if (!window.confirm(`Delete the untracked file ${c.path}? This cannot be undone.`)) return;
      await python.call('remove', `${repo}/${c.path}`);
      await python.call('sync');
      app.markBackupChanged();
      await app.refreshAll();
      return;
    }
    if (!window.confirm(`Discard your changes to ${c.path}? This cannot be undone.`)) return;
    await git(repo, 'restore', P(c.path));
  }

  async function discardAll() {
    if (!repo || !st) return;
    const tracked = st.changes.filter((c) => c.kind !== 'U' && c.kind !== 'C');
    if (!tracked.length) return;
    if (!window.confirm(`Discard changes to ${tracked.length} file${tracked.length > 1 ? 's' : ''}? This cannot be undone. (New, untracked files are kept.)`)) return;
    await git(repo, 'restore', ...tracked.map((c) => P(c.path)));
  }

  async function publish() {
    if (!repo || !st?.branch) return;
    if (!st.remotes.length) {
      const name = repo === ROOT ? 'workspace' : repo.split('/').pop();
      const where = await app.ask('Make a practice remote (a "server" folder in your browser)', `~/.remotes/${name}.git`, 'Create and publish');
      if (!where) return;
      if (!(await python.call('exists', where.replace(/^~/, ROOT)))) {
        if ((await git(null, 'init', '--bare', where)) !== 0) return;
      }
      if ((await git(repo, 'remote', 'add', 'origin', where)) !== 0) return;
    }
    await git(repo, 'push', '-u', st.remotes[0]?.name ?? 'origin', st.branch);
  }

  async function sync() {
    if (!repo) return;
    if ((await git(repo, 'pull')) !== 0) return;
    await git(repo, 'push');
  }

  async function newBranch() {
    branchMenu = false;
    const name = await app.ask('New branch name', '', 'Create and switch');
    if (name) await git(repo, 'switch', '-c', name.trim().replace(/\s+/g, '-'));
  }

  async function mergeBranch() {
    branchMenu = false;
    if (!st) return;
    const others = st.branches.filter((b) => b !== st!.branch);
    const name = await app.ask(`Merge which branch into ${st.branch}? (${others.join(', ') || 'no other branches'})`, others[0] ?? '', 'Merge');
    if (name) await git(repo, 'merge', name.trim());
  }

  function openFile(c: RepoChange) {
    if (!repo || c.kind === 'D') return;
    app.open(`${repo}/${c.path}`);
  }

  const kindTitle: Record<string, string> = { A: 'Added', M: 'Modified', D: 'Deleted', U: 'Untracked', C: 'Conflict' };
  const fileName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
  const folderOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const ago = (t: number) => {
    const s = Math.max(0, Date.now() / 1000 - t);
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
  };
</script>

{#snippet row(c: RepoChange, staged: boolean)}
  <div class="file" role="listitem" title="{c.path} · {kindTitle[c.kind]}">
    <button class="name" onclick={() => openFile(c)} class:deleted={c.kind === 'D'}>
      <span class="fname">{fileName(c.path)}</span>
      {#if folderOf(c.path)}<span class="folder">{folderOf(c.path)}</span>{/if}
    </button>
    <span class="acts">
      {#if staged}
        <button title="Unstage (git restore --staged)" onclick={() => git(repo, 'restore', '--staged', P(c.path))}><Icon name="minus" size={14} /></button>
      {:else}
        {#if c.kind !== 'C'}<button title={c.kind === 'U' ? 'Delete untracked file' : 'Discard changes (git restore)'} onclick={() => discard(c)}><Icon name="undo" size={14} /></button>{/if}
        <button title={c.kind === 'C' ? 'Mark resolved (git add)' : 'Stage (git add)'} onclick={() => git(repo, 'add', P(c.path))}><Icon name="plus" size={14} /></button>
      {/if}
    </span>
    <span class="kind k{c.kind}">{c.kind === 'C' ? '!' : c.kind}</span>
  </div>
{/snippet}

<div class="scm">
  <div class="head">
    <h2>Source Control</h2>
    <div class="actions">
      {#if st}
        <button title="Commit (git commit)" onclick={commit} disabled={running}><Icon name="check" size={15} /></button>
        <button title="Pull (git pull)" onclick={() => git(repo, 'pull')} disabled={running || !st.remotes.length}><Icon name="down" size={15} /></button>
        <button title="Push (git push)" onclick={() => git(repo, 'push')} disabled={running || !st.remotes.length}><Icon name="up" size={15} /></button>
      {/if}
      <button title="Refresh" onclick={load}><Icon name="refresh" size={14} /></button>
    </div>
  </div>

  {#if loading}
    <p class="info">Looking for repositories…</p>
  {:else if !repo || !st}
    <div class="empty">
      <p>Your workspace has no Git repository yet. Git keeps a history of your work, so you can go back, try ideas on branches and share changes.</p>
      <button class="primary" onclick={initRepo} disabled={running}>Initialize Repository</button>
      <button class="secondary" onclick={cloneRepo} disabled={running}>Clone Repository…</button>
      <p class="hint">Everything stays in this browser. A "remote" is a folder that acts like GitHub, so you can practise push and pull offline. Each button runs a <code>git</code> command in the terminal, and you can type them there too (<code>git help</code>).</p>
    </div>
  {:else}
    <div class="body">
      {#if repos.length > 1}
        <label class="repo">
          <span>Repository</span>
          <select bind:value={repo}>
            {#each repos as r (r)}<option value={r}>{label(r)}</option>{/each}
          </select>
        </label>
      {/if}

      {#if st.merging}
        <div class="merging">
          <Icon name="warning" size={14} />
          <span>{st.changes.some((c) => c.kind === 'C') ? 'Merge conflict: edit the files to keep what you want, then stage them and commit.' : 'Conflicts resolved. Commit to finish the merge.'}</span>
          <button onclick={() => git(repo, 'merge', '--abort')} disabled={running}>Abort merge</button>
        </div>
      {/if}

      <textarea
        class="msg"
        rows="2"
        placeholder={st.merging ? 'Message (leave empty for the default merge message)' : `Message (Ctrl+Enter to commit on "${st.branch ?? 'detached HEAD'}")`}
        bind:value={message}
        onkeydown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            commit();
          }
        }}
      ></textarea>
      <button class="primary wide" onclick={commit} disabled={running}><Icon name="check" size={14} /> Commit</button>
      {#if st.branch && st.head && !st.upstream}
        <button class="secondary wide" onclick={publish} disabled={running}><Icon name="up" size={14} /> Publish Branch</button>
      {:else if st.upstream && (st.ahead || st.behind)}
        <button class="secondary wide" onclick={sync} disabled={running}><Icon name="sync" size={14} /> Sync Changes {st.behind ? `${st.behind}↓` : ''} {st.ahead ? `${st.ahead}↑` : ''}</button>
      {/if}

      {#if st.changes.some((c) => c.kind === 'C')}
        <button class="section" onclick={() => (open.conflicts = !open.conflicts)}>
          <span class="chev" class:open={open.conflicts}><Icon name="chevron" size={11} /></span> Merge Changes
          <span class="count">{st.changes.filter((c) => c.kind === 'C').length}</span>
        </button>
        {#if open.conflicts}
          <div role="list">{#each st.changes.filter((c) => c.kind === 'C') as c (c.path)}{@render row(c, false)}{/each}</div>
        {/if}
      {/if}

      {#if st.staged.length}
        <div class="section-row">
          <button class="section" onclick={() => (open.staged = !open.staged)}>
            <span class="chev" class:open={open.staged}><Icon name="chevron" size={11} /></span> Staged Changes
          </button>
          <span class="acts">
            <button title="Unstage all (git restore --staged .)" onclick={() => git(repo, 'restore', '--staged', P('.'))}><Icon name="minus" size={14} /></button>
          </span>
          <span class="count">{st.staged.length}</span>
        </div>
        {#if open.staged}
          <div role="list">{#each st.staged as c (c.path)}{@render row(c, true)}{/each}</div>
        {/if}
      {/if}

      <div class="section-row">
        <button class="section" onclick={() => (open.changes = !open.changes)}>
          <span class="chev" class:open={open.changes}><Icon name="chevron" size={11} /></span> Changes
        </button>
        {#if st.changes.some((c) => c.kind !== 'C')}
          <span class="acts">
            <button title="Discard all changes (git restore)" onclick={discardAll}><Icon name="undo" size={14} /></button>
            <button title="Stage all changes (git add -A)" onclick={() => git(repo, 'add', '-A')}><Icon name="plus" size={14} /></button>
          </span>
        {/if}
        <span class="count">{st.changes.filter((c) => c.kind !== 'C').length}</span>
      </div>
      {#if open.changes}
        <div role="list">
          {#each st.changes.filter((c) => c.kind !== 'C') as c (c.path)}{@render row(c, false)}{/each}
          {#if !st.changes.length && !st.staged.length}<p class="info small">No changes since the last commit.</p>{/if}
        </div>
      {/if}

      <button class="section" onclick={() => (open.graph = !open.graph)}>
        <span class="chev" class:open={open.graph}><Icon name="chevron" size={11} /></span> Graph
      </button>
      {#if open.graph}
        <ol class="graph">
          {#each st.log as c (c.oid)}
            <li title="{c.oid}\n{c.author}">
              <span class="dot" class:merge={c.parents > 1}></span>
              <span class="cmsg">{c.message}</span>
              {#each c.refs as r (r)}<span class="ref" class:remote={r.includes('/') && !r.startsWith('HEAD')} class:tag={r.startsWith('tag:')}>{r.replace('HEAD -> ', '')}</span>{/each}
              <span class="when">{ago(c.timestamp)}</span>
            </li>
          {:else}
            <li class="none">No commits yet.</li>
          {/each}
        </ol>
      {/if}
    </div>

    <div class="foot">
      <button class="branch" onclick={(e) => { e.stopPropagation(); branchMenu = !branchMenu; }} title="Switch branch (git switch)">
        <Icon name="branch" size={14} /> {st.branch ?? (st.head ? st.head.slice(0, 7) : '')}
        {#if st.upstream}<span class="ab">{st.behind}↓ {st.ahead}↑</span>{/if}
      </button>
      <span class="where">{label(st.dir)}{st.remotes.length ? ` → ${st.remotes[0].url}` : ''}</span>
      {#if branchMenu}
        <div class="menu" role="menu">
          {#each st.branches as b (b)}
            <button role="menuitem" class:cur={b === st.branch} onclick={() => { branchMenu = false; if (b !== st?.branch) git(repo, 'switch', b); }}><Icon name="branch" size={13} /> {b}</button>
          {/each}
          <hr />
          <button role="menuitem" onclick={newBranch}><Icon name="plus" size={13} /> Create new branch…</button>
          <button role="menuitem" onclick={mergeBranch} disabled={st.branches.length < 2}><Icon name="sync" size={13} /> Merge a branch into {st.branch}…</button>
          <button role="menuitem" onclick={() => { branchMenu = false; git(repo, 'fetch'); }} disabled={!st.remotes.length}><Icon name="down" size={13} /> Fetch</button>
          <button role="menuitem" onclick={() => { branchMenu = false; cloneRepo(); }}><Icon name="copy" size={13} /> Clone a repository…</button>
        </div>
      {/if}
    </div>
  {/if}
</div>

<svelte:window onclick={() => (branchMenu = false)} />

<style>
  .scm {
    display: flex;
    flex-direction: column;
    height: 100%;
    font-size: 13px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 8px 6px 14px;
  }
  h2 {
    margin: 0;
    font-size: 11.5px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--text-dim);
    font-weight: 700;
  }
  .actions {
    display: flex;
  }
  .actions button,
  .acts button {
    background: none;
    border: none;
    color: var(--text-dim);
    padding: 3px 4px;
    border-radius: 5px;
    cursor: pointer;
    display: flex;
  }
  .actions button:hover:not(:disabled),
  .acts button:hover {
    color: var(--text);
    background: var(--row-hover);
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .body {
    flex: 1;
    overflow: auto;
    padding: 0 0 12px;
  }
  .info {
    color: var(--text-dim);
    padding: 6px 14px;
    margin: 0;
  }
  .info.small {
    font-size: 12px;
    padding: 4px 22px;
  }
  .empty {
    padding: 4px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    line-height: 1.5;
    color: var(--text-dim);
  }
  .empty p {
    margin: 0;
  }
  .hint {
    font-size: 12px;
    color: var(--text-faint);
  }
  code {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .primary,
  .secondary {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: none;
    border-radius: 5px;
    padding: 6px 10px;
    font: inherit;
    cursor: pointer;
  }
  .primary {
    background: var(--accent-strong);
    color: #fff;
  }
  .primary:hover:not(:disabled) {
    background: var(--accent);
  }
  .secondary {
    background: var(--input-bg);
    color: var(--text);
  }
  .wide {
    width: calc(100% - 28px);
    margin: 0 14px 6px;
  }
  .repo {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 2px 14px 8px;
    color: var(--text-dim);
    font-size: 12px;
  }
  .repo select {
    flex: 1;
    background: var(--input-bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 3px;
    font: inherit;
  }
  .merging {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin: 0 14px 8px;
    padding: 7px 9px;
    border-radius: 6px;
    background: var(--warn-bg);
    color: var(--warn-text);
    font-size: 12px;
    line-height: 1.4;
  }
  .merging span {
    flex: 1;
    min-width: 140px;
  }
  .merging button {
    background: none;
    border: 1px solid currentColor;
    color: inherit;
    border-radius: 4px;
    padding: 2px 7px;
    font: inherit;
    cursor: pointer;
  }
  .msg {
    display: block;
    width: calc(100% - 28px);
    margin: 0 14px 6px;
    box-sizing: border-box;
    resize: vertical;
    background: var(--input-bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 6px 8px;
    font: inherit;
  }
  .msg:focus {
    outline: 1px solid var(--accent);
  }
  .section-row {
    display: flex;
    align-items: center;
    padding-right: 10px;
  }
  .section {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    background: none;
    border: none;
    color: var(--text);
    font: inherit;
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    padding: 8px 8px 4px;
    cursor: pointer;
    text-align: left;
  }
  .section > .count {
    margin-left: auto;
    margin-right: 2px;
  }
  .count {
    font-size: 11px;
    background: var(--input-bg);
    color: var(--text-dim);
    border-radius: 9px;
    padding: 0 7px;
    font-weight: 600;
  }
  .chev {
    display: inline-flex;
    color: var(--text-faint);
    transition: transform 0.12s;
  }
  .chev.open {
    transform: rotate(90deg);
  }
  .acts {
    display: none;
  }
  .section-row:hover .acts,
  .file:hover .acts {
    display: flex;
  }
  .file {
    display: flex;
    align-items: center;
    padding: 1px 10px 1px 24px;
    gap: 4px;
  }
  .file:hover {
    background: var(--row-hover);
  }
  .name {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 6px;
    align-items: baseline;
    background: none;
    border: none;
    color: var(--text);
    font: inherit;
    text-align: left;
    padding: 3px 0;
    cursor: pointer;
    overflow: hidden;
    white-space: nowrap;
  }
  .name.deleted .fname {
    text-decoration: line-through;
  }
  .fname {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .folder {
    color: var(--text-faint);
    font-size: 11.5px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .kind {
    width: 14px;
    text-align: center;
    font-weight: 700;
    font-size: 12px;
  }
  .kU,
  .kA {
    color: #3fb27f;
  }
  .kM {
    color: #d7a43a;
  }
  .kD,
  .kC {
    color: var(--danger);
  }
  .graph {
    list-style: none;
    margin: 0;
    padding: 2px 10px 0 18px;
  }
  .graph li {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 0;
    position: relative;
    white-space: nowrap;
    overflow: hidden;
  }
  .graph li:not(:last-child)::before {
    content: '';
    position: absolute;
    left: 4px;
    top: 13px;
    height: 100%;
    border-left: 2px solid var(--accent);
    opacity: 0.6;
  }
  .graph .none {
    color: var(--text-dim);
  }
  .dot {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 2px solid var(--accent);
    background: var(--side);
    box-sizing: border-box;
    z-index: 1;
  }
  .dot.merge {
    background: var(--accent);
  }
  .cmsg {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ref {
    flex: none;
    font-size: 10.5px;
    padding: 0 6px;
    border-radius: 8px;
    background: var(--ok-bg);
    color: var(--ok-text);
  }
  .ref.remote {
    background: var(--selection);
    color: var(--text);
  }
  .ref.tag {
    background: var(--warn-bg);
    color: var(--warn-text);
  }
  .when {
    margin-left: auto;
    color: var(--text-faint);
    font-size: 11px;
    padding-left: 4px;
  }
  .foot {
    position: relative;
    display: flex;
    align-items: center;
    gap: 8px;
    border-top: 1px solid var(--border);
    padding: 6px 10px;
    font-size: 12px;
  }
  .branch {
    display: flex;
    align-items: center;
    gap: 5px;
    background: none;
    border: none;
    color: var(--text);
    font: inherit;
    cursor: pointer;
    padding: 3px 6px;
    border-radius: 5px;
  }
  .branch:hover {
    background: var(--row-hover);
  }
  .ab {
    color: var(--text-dim);
    white-space: nowrap;
  }
  .branch {
    white-space: nowrap;
  }
  .where {
    color: var(--text-faint);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .menu {
    position: absolute;
    bottom: 100%;
    left: 8px;
    z-index: 100;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 4px;
    box-shadow: var(--shadow);
    width: 240px;
  }
  .menu button {
    display: flex;
    gap: 8px;
    align-items: center;
    width: 100%;
    background: none;
    border: none;
    color: var(--text);
    text-align: left;
    padding: 6px 9px;
    border-radius: 5px;
    cursor: pointer;
    font: inherit;
  }
  .menu button:hover:not(:disabled) {
    background: var(--row-hover);
  }
  .menu button.cur {
    color: var(--accent);
    font-weight: 600;
  }
  .menu hr {
    border: none;
    border-top: 1px solid var(--border);
    margin: 4px 0;
  }
</style>
