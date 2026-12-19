<script lang="ts">
  import Icon from './components/Icon.svelte';
  import Explorer from './components/Explorer.svelte';
  import SourceControl from './components/SourceControl.svelte';
  import Help from './components/Help.svelte';
  import Welcome from './components/Welcome.svelte';
  import CodeEditor from './components/CodeEditor.svelte';
  import Notebook from './components/Notebook.svelte';
  import FileViews from './components/FileViews.svelte';
  import TerminalPanel from './components/TerminalPanel.svelte';
  import Panels from './components/Panels.svelte';
  import { app, baseName, closeListeners, renameListeners } from './state.svelte';
  import { disposeModel, renameModel } from './editor/models';
  import { python } from './python/client';

  let sideWidth = $state(260);
  let panelHeight = $state(260);
  let installPrompt = $state<any>(null);
  let promptValue = $state('');
  let backupNow = $state(Date.now());

  closeListeners.add((p) => disposeModel(p));
  renameListeners.add((from, to) => renameModel(from, to));

  $effect(() => {
    document.documentElement.dataset.theme = app.settings.theme;
  });
  $effect(() => {
    if (app.prompt) promptValue = app.prompt.value;
  });
  $effect(() => {
    if (app.backup.changedAt === null) return;
    const timer = window.setInterval(() => (backupNow = Date.now()), 1000);
    return () => window.clearInterval(timer);
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
  });

  function showSide(s: typeof app.side) {
    if (app.side === s && app.sideOpen) app.sideOpen = false;
    else {
      app.side = s;
      app.sideOpen = true;
    }
  }

  function toggleTheme() {
    app.settings.theme = app.settings.theme === 'dark' ? 'light' : 'dark';
    app.saveSettings();
  }

  function drag(e: PointerEvent, which: 'side' | 'panel') {
    const startY = e.clientY, startH = panelHeight;
    const move = (ev: PointerEvent) => {
      if (which === 'side') sideWidth = Math.max(180, Math.min(520, ev.clientX - 48));
      else panelHeight = Math.max(100, Math.min(window.innerHeight - 160, startH + (startY - ev.clientY)));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    e.preventDefault();
  }

  function onKey(e: KeyboardEvent) {
    if (e.ctrlKey && (e.key === '`' || e.code === 'Backquote')) {
      e.preventDefault();
      if (app.panelOpen && app.panel === 'terminal') app.panelOpen = false;
      else {
        app.panelOpen = true;
        app.panel = 'terminal';
      }
    }
  }

  function closePrompt(v: string | null) {
    app.prompt?.resolve(v);
    app.prompt = null;
  }

  function beforeUnload(e: BeforeUnloadEvent) {
    if (app.backup.changedAt === null) return;
    e.preventDefault();
    e.returnValue = '';
  }

  function onStorage(e: StorageEvent) {
    if (e.key === 'pycode:backup') app.syncBackup(e.newValue);
    else if (e.key === null || e.key.startsWith('pycode:')) app.markBackupChanged();
  }

  function elapsedSinceBackup(timestamp: number) {
    const minutes = Math.floor((backupNow - timestamp) / 60_000);
    if (minutes < 1) return 'Less than a minute';
    if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
      const remainingMinutes = minutes % 60;
      return `${hours} ${hours === 1 ? 'hour' : 'hours'}${remainingMinutes ? ` ${remainingMinutes} ${remainingMinutes === 1 ? 'minute' : 'minutes'}` : ''}`;
    }
    const days = Math.floor(hours / 24);
    return `${days} ${days === 1 ? 'day' : 'days'}`;
  }

  const problemCount = $derived(Object.entries(app.problems).filter(([p]) => app.tabs.some((t) => t.path === p)).reduce((n, [, l]) => n + l.length, 0));
  const tabIcon = (p: string) => (/\.ipynb$/i.test(p) ? 'notebook' : /\.pyw?$/i.test(p) ? 'python' : /\.(png|jpe?g|gif|svg|webp)$/i.test(p) ? 'image' : /\.csv$/i.test(p) ? 'table' : 'file');
</script>

<svelte:window onkeydown={onKey} onbeforeunload={beforeUnload} onstorage={onStorage} />

<div class="app">
  {#if app.stackSwitchingSupported === false}
    <div class="compat-banner" role="status" aria-label="Browser compatibility warning">
      WebAssembly stack switching is unavailable in this browser. Some Python features, including on-demand package loading, may not work. Check your browser security settings or use a browser with JSPI support.
    </div>
  {/if}
  {#if app.backup.changedAt !== null}
    <div class="backup-banner" role="region" aria-label="Backup reminder">
      <span>{elapsedSinceBackup(app.backup.changedAt)} since you last backed up. Changes could be lost if you leave. <button class="backup-link" onclick={() => app.downloadAll()} disabled={app.busy || app.backupDownloading}>Download all data</button> before leaving this site.</span>
    </div>
  {/if}
  <div class="top">
    <nav class="rail" aria-label="Main">
      <button class="logo" title="Home" onclick={() => (app.active = null)}>
        <svg viewBox="0 0 64 64" width="28" height="28" aria-hidden="true"><path d="M31.5 9c-9 0-8.4 3.9-8.4 3.9v4.1h8.6v1.2H19.6S14 17.6 14 26.5s4.9 8.6 4.9 8.6h2.9V31s-.2-4.9 4.8-4.9h8.4s4.7.1 4.7-4.5v-7.7S40.4 9 31.5 9z" fill="#4f9cf7" /><path d="M32.5 55c9 0 8.4-3.9 8.4-3.9V47h-8.6v-1.2h12.1S50 46.4 50 37.5s-4.9-8.6-4.9-8.6h-2.9V33s.2 4.9-4.8 4.9H29s-4.7-.1-4.7 4.5v7.7S23.6 55 32.5 55z" fill="#f5c542" /></svg>
      </button>
      <button class="rail-btn" class:on={app.sideOpen && app.side === 'explorer'} onclick={() => showSide('explorer')} title="Explorer"><Icon name="files" size={21} /></button>
      <button class="rail-btn" class:on={app.sideOpen && app.side === 'git'} onclick={() => showSide('git')} title="Source Control (Git)"><Icon name="branch" size={20} /></button>
      <button class="rail-btn" class:on={app.panelOpen && app.panel === 'terminal'} onclick={() => { app.panelOpen = !(app.panelOpen && app.panel === 'terminal'); app.panel = 'terminal'; }} title="Terminal (Ctrl+`)"><Icon name="terminal" size={20} /></button>
      <span class="grow"></span>
      {#if installPrompt}
        <button class="rail-btn" onclick={async () => { await installPrompt.prompt(); installPrompt = null; }} title="Install pycode as an app"><Icon name="install" size={20} /></button>
      {/if}
      <button class="rail-btn" onclick={toggleTheme} title="Switch theme"><Icon name={app.settings.theme === 'dark' ? 'sun' : 'moon'} size={20} /></button>
      <button class="rail-btn" class:on={app.sideOpen && app.side === 'help'} onclick={() => showSide('help')} title="Settings & help"><Icon name="settings" size={20} /></button>
    </nav>

    {#if app.sideOpen}
      <aside class="side" style="width:{sideWidth}px">
        {#if app.side === 'explorer'}<Explorer />{:else if app.side === 'git'}<SourceControl />{:else}<Help />{/if}
      </aside>
      <div class="vsplit" onpointerdown={(e) => drag(e, 'side')} role="separator" aria-orientation="vertical" aria-label="Resize"></div>
    {/if}

    <main class="main">
      <div class="work">
        <div class="tabbar" role="tablist">
          {#each app.tabs as t (t.path)}
            <div class="tab" class:on={t.path === app.active} role="tab" aria-selected={t.path === app.active} onauxclick={(e) => e.button === 1 && app.close(t.path)} title={t.path}>
              <button class="tab-title" onclick={() => { app.active = t.path; if (t.kind === 'notebook') app.notebook = t.path; app.persistTabs(); }}>
                <span class="ticon {tabIcon(t.path)}"><Icon name={tabIcon(t.path)} size={13} /></span>
                <span class="tname">{baseName(t.path)}</span>
              </button>
              <button class="tab-x" class:dirty={t.dirty} onclick={() => app.close(t.path)} title={t.dirty ? 'Unsaved changes' : 'Close'}>
                {#if t.dirty}<span class="dot-dirty">●</span>{/if}<span class="x"><Icon name="x" size={12} /></span>
              </button>
            </div>
          {/each}
        </div>
        <div class="content">
          {#each app.tabs as t (t.path)}
            <div class="view" class:hidden={t.path !== app.active}>
              {#if t.kind === 'notebook'}
                <Notebook path={t.path} />
              {:else if t.kind === 'image' || t.kind === 'csv'}
                <FileViews path={t.path} kind={t.kind} />
              {:else}
                <CodeEditor path={t.path} />
              {/if}
            </div>
          {/each}
          {#if !app.activeTab}
            <div class="view scroll"><Welcome /></div>
          {/if}
        </div>
      </div>

      <div class="hsplit" class:hidden={!app.panelOpen} onpointerdown={(e) => drag(e, 'panel')} role="separator" aria-orientation="horizontal" aria-label="Resize"></div>
      <section class="panel" class:hidden={!app.panelOpen} style="height:{panelHeight}px">
        <div class="ptabs">
          {#each [['terminal', 'Terminal'], ['plots', 'Plots'], ['variables', 'Variables'], ['problems', 'Problems']] as [id, label]}
            <button class="ptab" class:on={app.panel === id} onclick={() => (app.panel = id as typeof app.panel)}>
              {label}{#if id === 'problems' && problemCount}<span class="badge">{problemCount}</span>{/if}
            </button>
          {/each}
          <span class="grow"></span>
          {#if app.busy}
            <button class="btn ghost small" onclick={() => python.stop()} title="Stop the running program">■ Stop</button>
          {/if}
          <button class="pclose" onclick={() => (app.panelOpen = false)} title="Hide panel"><Icon name="x" size={13} /></button>
        </div>
        <div class="pbody">
          <div class="pfill" class:hidden={app.panel !== 'terminal'}><TerminalPanel visible={app.panelOpen && app.panel === 'terminal'} /></div>
          {#if app.panel !== 'terminal'}<div class="pfill"><Panels panel={app.panel as 'plots' | 'variables' | 'problems'} /></div>{/if}
        </div>
      </section>
    </main>
  </div>

  <footer class="status">
    <span class="st" class:busy={app.busy || app.status === 'starting'} class:err={app.status === 'error'}>
      <Icon name="python" size={13} /> Python {app.pythonVersion || ''} · {app.statusText}
    </span>
    <span class="grow"></span>
    {#if app.activeTab && app.activeTab.kind !== 'image'}
      <span>Ln {app.cursor.line}, Col {app.cursor.column}</span>
      <span>Spaces: 4</span>
      <span>{app.activeTab.kind === 'notebook' ? 'Jupyter notebook' : /\.pyw?$/.test(app.activeTab.path) ? 'Python' : 'Text'}</span>
    {/if}
    <button class="sbtn" onclick={() => { app.panelOpen = true; app.panel = 'problems'; }}><Icon name="warning" size={12} /> {problemCount}</button>
  </footer>
</div>

{#if app.prompt}
  <div class="backdrop" onpointerdown={(e) => e.target === e.currentTarget && closePrompt(null)} role="presentation">
    <form class="dialog" onsubmit={(e) => (e.preventDefault(), closePrompt(promptValue.trim() || null))}>
      <h2>{app.prompt.title}</h2>
      <!-- svelte-ignore a11y_autofocus -->
      <input bind:value={promptValue} autofocus spellcheck="false" onfocus={(e) => {
        const el = e.currentTarget as HTMLInputElement;
        const dot = el.value.lastIndexOf('.');
        el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
      }} onkeydown={(e) => e.key === 'Escape' && closePrompt(null)} />
      <div class="actions">
        <button type="button" class="btn" onclick={() => closePrompt(null)}>Cancel</button>
        <button type="submit" class="btn primary">{app.prompt.ok}</button>
      </div>
    </form>
  </div>
{/if}

<div class="toasts" aria-live="polite">
  {#each app.toasts as t (t.id)}
    <div class="toast {t.kind}"><span>{t.text}</span><button onclick={() => app.dismiss(t.id)} aria-label="Dismiss"><Icon name="x" size={12} /></button></div>
  {/each}
</div>

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }
  .backup-banner,
  .compat-banner {
    flex: none;
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 8px 14px;
    background: var(--warn-bg);
    color: var(--warn-text);
    border-bottom: 1px solid var(--border);
    font-size: 13px;
    line-height: 1.4;
    text-align: center;
  }
  .backup-link {
    background: none;
    border: 0;
    color: inherit;
    font: inherit;
    font-weight: 700;
    text-decoration: underline;
    cursor: pointer;
    padding: 0;
  }
  .backup-link:disabled {
    opacity: 0.6;
    cursor: wait;
  }
  .top {
    flex: 1;
    display: flex;
    min-height: 0;
  }
  .rail {
    width: 48px;
    flex: none;
    background: var(--rail);
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 8px 0;
    gap: 4px;
    border-right: 1px solid var(--border);
  }
  .logo {
    background: none;
    border: none;
    cursor: pointer;
    padding: 2px;
    margin-bottom: 8px;
  }
  .rail-btn {
    width: 38px;
    height: 38px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    color: var(--text-dim);
    border-radius: 8px;
    cursor: pointer;
    position: relative;
  }
  .rail-btn:hover {
    color: var(--text);
    background: var(--row-hover);
  }
  .rail-btn.on {
    color: var(--text);
  }
  .rail-btn.on::before {
    content: '';
    position: absolute;
    left: -5px;
    top: 8px;
    bottom: 8px;
    width: 3px;
    border-radius: 2px;
    background: var(--accent);
  }
  .grow {
    flex: 1;
  }
  .side {
    flex: none;
    background: var(--side);
    overflow: hidden;
  }
  .vsplit {
    width: 5px;
    margin: 0 -2px;
    z-index: 5;
    cursor: col-resize;
    background: linear-gradient(to right, transparent 2px, var(--border) 2px, var(--border) 3px, transparent 3px);
    flex: none;
  }
  .hsplit {
    height: 5px;
    margin: -2px 0;
    z-index: 5;
    cursor: row-resize;
    background: linear-gradient(to bottom, transparent 2px, var(--border) 2px, var(--border) 3px, transparent 3px);
    flex: none;
  }
  .vsplit:hover,
  .hsplit:hover {
    background: var(--accent);
  }
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .work {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .tabbar {
    display: flex;
    background: var(--side);
    border-bottom: 1px solid var(--border);
    overflow-x: auto;
    min-height: 36px;
    scrollbar-width: thin;
  }
  .tab {
    display: flex;
    align-items: center;
    border-right: 1px solid var(--border);
    flex: none;
    max-width: 220px;
    position: relative;
  }
  .tab.on {
    background: var(--bg);
  }
  .tab.on::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 2px;
    background: var(--accent);
  }
  .tab-title {
    display: flex;
    align-items: center;
    gap: 6px;
    background: none;
    border: none;
    color: var(--text-dim);
    font: inherit;
    font-size: 13px;
    padding: 0 4px 0 12px;
    height: 100%;
    cursor: pointer;
    min-width: 0;
  }
  .tab.on .tab-title {
    color: var(--text);
  }
  .tname {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ticon {
    display: inline-flex;
  }
  .ticon.python {
    color: #f5c542;
  }
  .ticon.notebook {
    color: #f0883e;
  }
  .ticon.table {
    color: #3fb27f;
  }
  .tab-x {
    background: none;
    border: none;
    color: var(--text-faint);
    width: 22px;
    height: 22px;
    margin-right: 6px;
    border-radius: 4px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .tab-x:hover {
    background: var(--row-hover);
    color: var(--text);
  }
  .tab-x .x {
    display: inline-flex;
  }
  .tab-x.dirty .x {
    display: none;
  }
  .tab-x.dirty:hover .x {
    display: inline-flex;
  }
  .tab-x.dirty:hover .dot-dirty {
    display: none;
  }
  .dot-dirty {
    font-size: 12px;
    color: var(--text);
  }
  .content {
    flex: 1;
    min-height: 0;
    position: relative;
    background: var(--bg);
  }
  .view {
    position: absolute;
    inset: 0;
  }
  .scroll {
    overflow: auto;
  }
  .hidden {
    display: none !important;
  }
  .panel {
    flex: none;
    display: flex;
    flex-direction: column;
    background: var(--editor-bg);
  }
  .ptabs {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 0 8px;
    min-height: 32px;
    border-bottom: 1px solid var(--border);
  }
  .ptab {
    background: none;
    border: none;
    border-bottom: 2px solid transparent;
    color: var(--text-dim);
    font: inherit;
    font-size: 11.5px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    padding: 8px 10px 6px;
    cursor: pointer;
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .ptab.on {
    color: var(--text);
    border-bottom-color: var(--accent);
  }
  .badge {
    background: var(--input-bg);
    border-radius: 8px;
    padding: 0 6px;
    font-size: 10.5px;
  }
  .pclose {
    background: none;
    border: none;
    color: var(--text-faint);
    cursor: pointer;
    padding: 4px;
    display: flex;
  }
  .pbody {
    flex: 1;
    min-height: 0;
    position: relative;
  }
  .pfill {
    position: absolute;
    inset: 0;
  }
  .status {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 0 12px;
    height: 24px;
    flex: none;
    background: var(--accent-strong);
    color: #fff;
    font-size: 12px;
  }
  .st {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .st.busy {
    animation: pulse 1.2s ease-in-out infinite;
  }
  .st.err {
    color: #ffd4d4;
  }
  .sbtn {
    background: none;
    border: none;
    color: inherit;
    font: inherit;
    display: flex;
    gap: 4px;
    align-items: center;
    cursor: pointer;
  }
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding-top: 15vh;
    z-index: 200;
  }
  .dialog {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: var(--shadow);
    width: min(460px, 92vw);
    padding: 18px 20px;
  }
  .dialog h2 {
    margin: 0 0 12px;
    font-size: 15px;
  }
  .dialog input {
    width: 100%;
    font-family: var(--mono);
    font-size: 14px;
    padding: 8px 10px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 14px;
  }
  .toasts {
    position: fixed;
    right: 16px;
    bottom: 36px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 300;
    max-width: 420px;
  }
  .toast {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    background: var(--panel);
    border: 1px solid var(--border);
    border-left: 4px solid var(--accent);
    border-radius: 8px;
    padding: 10px 12px;
    box-shadow: var(--shadow);
    font-size: 13.5px;
    line-height: 1.45;
  }
  .toast.success {
    border-left-color: var(--ok);
  }
  .toast.error {
    border-left-color: var(--danger);
  }
  .toast span {
    flex: 1;
  }
  .toast button {
    background: none;
    border: none;
    color: var(--text-faint);
    cursor: pointer;
  }
</style>
