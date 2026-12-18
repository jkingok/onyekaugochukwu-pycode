<script lang="ts">
  import { app } from '../state.svelte';
  import { lock } from '../lib/assets';
  import { files } from 'virtual:pycode-assets';

  const isSingleFile = import.meta.env.MODE === 'single';
  const hosted = location.protocol.startsWith('http');
  const bundled = new Set(Object.keys(files).filter((f) => f.startsWith('pkg/')).map((f) => f.slice(4)));
  const featured = ['numpy', 'pandas', 'polars', 'duckdb', 'pyarrow', 'matplotlib', 'seaborn', 'scipy', 'scikit-learn', 'statsmodels', 'openpyxl', 'pytest'];
  const pkgs = featured
    .map((n) => lock.packages[n])
    .filter(Boolean)
    .map((p) => ({ name: p.name, version: (p as any).version as string, offline: bundled.has(p.file_name) }));
  let backupInput: HTMLInputElement;
</script>

<div class="help">
  <div class="head"><h2>Settings & help</h2></div>

  <section>
    <h3>Settings</h3>
    <label class="row">
      Theme
      <select bind:value={app.settings.theme} onchange={() => app.saveSettings()}>
        <option value="dark">Dark</option>
        <option value="light">Light</option>
      </select>
    </label>
    <label class="row">
      Editor text size
      <select bind:value={app.settings.fontSize} onchange={() => app.saveSettings()}>
        {#each [12, 13, 14, 15, 16, 18, 20, 24] as s}<option value={s}>{s}px</option>{/each}
      </select>
    </label>
    <label class="row check"><input type="checkbox" bind:checked={app.settings.autoSave} onchange={() => app.saveSettings()} /> Save files automatically</label>
    <label class="row check"><input type="checkbox" bind:checked={app.settings.formatOnSave} onchange={() => app.saveSettings()} /> Format Python files when saving (Ruff)</label>
  </section>

  <section>
    <h3>Keyboard shortcuts</h3>
    <dl>
      <dt><kbd>F5</kbd></dt><dd>Run the current Python file</dd>
      <dt><kbd>Shift</kbd>+<kbd>Enter</kbd></dt><dd>Run a notebook cell and move on</dd>
      <dt><kbd>Ctrl</kbd>+<kbd>Enter</kbd></dt><dd>Run a notebook cell and stay</dd>
      <dt><kbd>Ctrl</kbd>+<kbd>S</kbd></dt><dd>Save</dd>
      <dt><kbd>Ctrl</kbd>+<kbd>Space</kbd></dt><dd>Show suggestions</dd>
      <dt><kbd>F12</kbd></dt><dd>Go to definition</dd>
      <dt><kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>F</kbd></dt><dd>Format the file</dd>
      <dt><kbd>F1</kbd></dt><dd>Command palette (in the editor)</dd>
      <dt><kbd>Ctrl</kbd>+<kbd>`</kbd></dt><dd>Show or hide the terminal</dd>
      <dt><kbd>Ctrl</kbd>+<kbd>C</kbd></dt><dd>Stop a running program (in the terminal)</dd>
    </dl>
  </section>

  <section>
    <h3>Packages</h3>
    <p>Python {app.pythonVersion}. These are ready to import{isSingleFile ? '' : ' and work offline'}:</p>
    <ul class="pkgs">
      {#each pkgs as p}<li><code>{p.name}</code> {p.version}{#if !p.offline}&nbsp;<span class="online">· downloads when first used</span>{/if}</li>{/each}
    </ul>
    <p>Install others in the terminal with <code>pip install name</code> (needs internet). Packages with compiled code that hasn't been built for the browser, such as TensorFlow and PyTorch, can't be installed.</p>
  </section>

  <section>
    <h3>Your files</h3>
    <p>Your files are kept in this browser on this computer. To move work to another computer, right-click a file and choose <b>Download</b>, then upload it there.</p>
    <p>To restore a backup ZIP, choose it below. Restoring replaces the current workspace and saved pycode browser data.</p>
    <button class="restore" onclick={() => backupInput.click()} disabled={app.status !== 'ready' || app.busy || app.backupDownloading || app.backupRestoring}>
      {app.backupRestoring ? 'Restoring backup…' : 'Restore from backup…'}
    </button>
    <input
      type="file"
      accept=".zip,application/zip"
      hidden
      bind:this={backupInput}
      onchange={async () => {
        const file = backupInput.files?.[0];
        backupInput.value = '';
        if (file) await app.restoreBackup(file);
      }}
    />
  </section>

  <section>
    <h3>Use pycode offline</h3>
    {#if isSingleFile}
      <p>You're using the single-file version: double-click <code>pycode.html</code> to open it without internet.</p>
    {:else if hosted}
      <p><b>Install it as an app:</b> in Chrome or Edge, click the install icon at the right of the address bar. pycode then opens from your desktop and works offline.</p>
      <p><b>Or download one file:</b> <a href="./pycode.html" download>pycode.html</a> runs when you double-click it.</p>
    {/if}
  </section>
</div>

<style>
  .help {
    height: 100%;
    overflow: auto;
    padding-bottom: 20px;
  }
  .head {
    padding: 14px 14px 6px;
  }
  h2 {
    margin: 0;
    font-size: 11.5px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--text-dim);
    font-weight: 700;
  }
  section {
    padding: 4px 16px 8px;
  }
  h3 {
    font-size: 13.5px;
    margin: 12px 0 8px;
  }
  p {
    font-size: 13px;
    line-height: 1.55;
    color: var(--text-dim);
    margin: 0 0 8px;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 13px;
    margin-bottom: 8px;
  }
  .row.check {
    justify-content: flex-start;
  }
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 6px 10px;
    font-size: 12.5px;
    margin: 0;
  }
  dt {
    white-space: nowrap;
  }
  dd {
    margin: 0;
    color: var(--text-dim);
  }
  kbd {
    font-family: var(--mono);
    font-size: 11px;
    border: 1px solid var(--border);
    border-bottom-width: 2px;
    border-radius: 4px;
    padding: 0 4px;
    background: var(--input-bg);
  }
  code {
    font-family: var(--mono);
    font-size: 12px;
  }
  .pkgs {
    margin: 0 0 8px;
    padding-left: 18px;
    font-size: 12.5px;
    color: var(--text-dim);
    line-height: 1.8;
  }
  .online {
    color: var(--text-faint);
  }
  a {
    color: var(--accent);
  }
  .restore {
    border: 1px solid var(--border);
    border-radius: 5px;
    background: var(--input-bg);
    color: var(--text);
    padding: 6px 9px;
    font: inherit;
    font-size: 12.5px;
    cursor: pointer;
  }
  .restore:hover:not(:disabled) {
    background: var(--row-hover);
  }
  .restore:disabled {
    opacity: 0.6;
    cursor: wait;
  }
</style>
