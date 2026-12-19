<script lang="ts">
  import { app } from '../state.svelte';
  import { dotnet } from '../dotnet/client';

  const isSingleFile = import.meta.env.MODE === 'single';
  const hosted = location.protocol.startsWith('http');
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
    <label class="row check"><input type="checkbox" bind:checked={app.settings.formatOnSave} onchange={() => app.saveSettings()} /> Format C# files when saving</label>
  </section>

  <section>
    <h3>Keyboard shortcuts</h3>
    <dl>
      <dt><kbd>F5</kbd></dt><dd>Run the current C# file</dd>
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
    <h3>C# and .NET</h3>
    <p>C# {app.csharpVersion} on .NET {app.dotnetVersion}, compiled by Roslyn (the real C# compiler) and run by .NET's WebAssembly runtime, all in this browser{isSingleFile ? '' : ', offline'}.</p>
    <p>Programs work like a .NET 10 console app: the usual <code>using</code>s are already there (<code>System</code>, <code>System.Linq</code>, <code>System.IO</code>, collections, tasks), and nullable warnings are on. A file with top-level statements is compiled with the other <code>.cs</code> files in its folder that only hold classes, records and so on.</p>
    <p><b>The console:</b> <code>ReadLine</code>, <code>ReadKey</code>, <code>KeyAvailable</code>, colours, <code>Clear</code>, the cursor position and the window size all work in the terminal.{#if !dotnet.canInput} <span class="online">Typed input needs the hosted site or the installed app; this page can't pause a program while it waits.</span>{/if}</p>
    <p><b>Packages:</b> <code>dotnet add package Name</code> downloads a NuGet package (needs internet once) for every program; a <code>#:package Name@1.0.0</code> line at the top of a file does the same for that file. Packages built for .NET or .NET Standard work, unless they need native code, threads or a real operating system.</p>
    <p><b>XAML:</b> {#if isSingleFile}the hosted site previews <code>.xaml</code> files as you type.{:else}open a <code>.xaml</code> file (try <code>examples/xaml/MainWindow.xaml</code>) and the preview draws it as you type. It uses OpenSilver, a browser version of WPF's XAML: layout panels, controls, styles and bindings work, but code-behind and event handlers don't run.{/if}</p>
    <p><b>Not available in a browser:</b> starting threads that block (<code>Thread</code>, <code>Task.Wait</code>, <code>.Result</code>; use <code>await</code> instead), processes, sockets, and ASP.NET.</p>
  </section>

  <section>
    <h3>Your files</h3>
    <p>Your files are kept in this browser on this computer. To move work to another computer, right-click a file and choose <b>Download</b>, then upload it there.</p>
    <p>To restore a backup ZIP, choose it below. Restoring replaces the current workspace and saved csharpcode browser data.</p>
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
    <h3>Use csharpcode offline</h3>
    {#if isSingleFile}
      <p>You're using the single-file version: double-click <code>csharpcode.html</code> to open it without internet. Programs that read typed input (<code>Console.ReadLine</code>, <code>ReadKey</code>) need the hosted site or the installed app.</p>
    {:else if hosted}
      <p><b>Install it as an app:</b> in Chrome or Edge, click the install icon at the right of the address bar. csharpcode then opens from your desktop and works offline.</p>
      <p><b>Or download one file:</b> <a href="./csharpcode.html" download>csharpcode.html</a> runs when you double-click it (without typed console input).</p>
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
