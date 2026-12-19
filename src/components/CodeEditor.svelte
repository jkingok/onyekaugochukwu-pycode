<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { monaco, lint, formatCSharp } from '../editor/setup';
  import { openModel, getEntry, reloadIfClean, revealers } from '../editor/models';
  import { app, relPath } from '../state.svelte';
  import { terminal } from '../terminal/instance';
  import Icon from './Icon.svelte';

  let { path }: { path: string } = $props();

  let host: HTMLDivElement;
  let editor: monaco.editor.IStandaloneCodeEditor | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let lintTimer: ReturnType<typeof setTimeout> | undefined;
  let loadError = $state('');
  const isCSharp = $derived(/\.cs$/i.test(path));
  // XAML practice: OpenSilver draws the file beside the editor (hosted build only, see xaml/).
  const canPreview = $derived(import.meta.env.MODE !== 'single' && /\.xaml$/i.test(path));
  let preview = $state(true);
  let frame = $state<HTMLIFrameElement>();
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let previewError = $state('');

  function sendPreview() {
    const e = getEntry(path);
    if (e && frame?.contentWindow) frame.contentWindow.postMessage({ xaml: e.model.getValue() }, location.origin);
  }

  function onPreviewMessage(ev: MessageEvent) {
    if (!frame || ev.source !== frame.contentWindow) return;
    if (ev.data?.xamlPreview === 'ready') sendPreview();
    else if (ev.data?.xamlPreview === 'rendered') previewError = ev.data.error ?? '';
  }

  async function save() {
    const e = getEntry(path);
    if (!e) return;
    clearTimeout(saveTimer);
    if (app.settings.formatOnSave && isCSharp) {
      try {
        const formatted = await formatCSharp(path, e.model.getValue());
        if (formatted !== e.model.getValue()) e.model.pushEditOperations([], [{ range: e.model.getFullModelRange(), text: formatted }], () => null);
      } catch {
        /* syntax error: save as is */
      }
    }
    const version = e.model.getAlternativeVersionId();
    await app.writeFile(path, e.model.getValue());
    e.savedVersion = version;
    app.setDirty(path, e.model.getAlternativeVersionId() !== e.savedVersion);
  }

  export async function run() {
    await save();
    app.panelOpen = true;
    app.panel = 'terminal';
    const shell = terminal.shell;
    if (!shell) return;
    const target = path.startsWith(shell.cwd + '/') ? path.slice(shell.cwd.length + 1) : path;
    await shell.run(`dotnet run ${/\s/.test(target) ? `"${target}"` : target}`);
  }

  async function runLint() {
    const e = getEntry(path);
    if (e) app.problems[path] = await lint(e.model);
  }

  onMount(async () => {
    let entry;
    try {
      entry = await openModel(path);
    } catch (err: any) {
      loadError = String(err?.message ?? err);
      return;
    }
    editor = monaco.editor.create(host, {
      model: entry.model,
      theme: app.settings.theme === 'dark' ? 'csharpcode-dark' : 'csharpcode-light',
      fontSize: app.settings.fontSize,
      fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, 'SF Mono', Menlo, monospace",
      fontLigatures: true,
      automaticLayout: true,
      minimap: { enabled: true, scale: 1, renderCharacters: false },
      scrollBeyondLastLine: false,
      tabSize: 4,
      insertSpaces: true,
      renderWhitespace: 'selection',
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: 'active', indentation: true },
      stickyScroll: { enabled: true },
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      suggest: { showStatusBar: true, preview: true },
      quickSuggestions: { other: true, comments: false, strings: false },
      parameterHints: { enabled: true },
      padding: { top: 8 },
      'semanticHighlighting.enabled': false,
    } as monaco.editor.IStandaloneEditorConstructionOptions);
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save());
    editor.addCommand(monaco.KeyCode.F5, () => (isCSharp ? run() : undefined));
    editor.onDidChangeModelContent(() => {
      const e = getEntry(path)!;
      app.setDirty(path, e.model.getAlternativeVersionId() !== e.savedVersion);
      clearTimeout(lintTimer);
      lintTimer = setTimeout(runLint, 300);
      if (canPreview && preview) {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(sendPreview, 300);
      }
      if (app.settings.autoSave) {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 1000);
      }
    });
    editor.onDidChangeCursorPosition((e) => (app.cursor = { line: e.position.lineNumber, column: e.position.column }));
    revealers.set(path, (line, column) => {
      editor?.revealLineInCenter(line);
      editor?.setPosition({ lineNumber: line, column });
      editor?.focus();
    });
    runLint();
    editor.focus();
    addEventListener('message', onPreviewMessage);
  });

  onDestroy(() => {
    clearTimeout(lintTimer);
    clearTimeout(previewTimer);
    removeEventListener('message', onPreviewMessage);
    if (saveTimer) {
      clearTimeout(saveTimer);
      if (app.settings.autoSave) save();
    }
    revealers.delete(path);
    editor?.dispose();
  });

  $effect(() => {
    editor?.updateOptions({ fontSize: app.settings.fontSize });
    monaco.editor.setTheme(app.settings.theme === 'dark' ? 'csharpcode-dark' : 'csharpcode-light');
  });

  // Files changed by a script run: refresh this editor if it has no unsaved edits.
  $effect(() => {
    app.fileChanged;
    reloadIfClean(path);
  });
</script>

<div class="code-view">
  <div class="bar">
    <span class="crumbs">{relPath(path).split('/').join(' › ')}</span>
    <span class="grow"></span>
    {#if canPreview}
      <button class="btn ghost small" class:on={preview} onclick={() => (preview = !preview)} title="Show the XAML drawn by OpenSilver, a WPF-style XAML engine for the browser">Preview</button>
    {/if}
    {#if isCSharp}
      <button class="btn ghost small" onclick={() => editor?.getAction('editor.action.formatDocument')?.run()} title="Format the file (Shift+Alt+F)"><Icon name="format" size={13} /> Format</button>
      <button class="btn primary small" onclick={run} disabled={app.status !== 'ready'} title="Save and run in the terminal (F5)"><Icon name="play" size={12} /> Run</button>
    {/if}
  </div>
  {#if loadError}
    <div class="error">Could not open {relPath(path)}: {loadError}</div>
  {/if}
  <div class="split">
    <div class="editor" bind:this={host}></div>
    {#if canPreview && preview}
      <div class="preview">
        <iframe bind:this={frame} src="xaml/" title="XAML preview"></iframe>
        {#if previewError}<div class="preview-error" title={previewError}>{previewError}</div>{/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .code-view {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    min-height: 34px;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }
  .crumbs {
    font-size: 12.5px;
    color: var(--text-dim);
  }
  .grow {
    flex: 1;
  }
  .split {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .editor {
    flex: 1;
    min-width: 0;
  }
  .preview {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    border-left: 1px solid var(--border);
  }
  .preview iframe {
    flex: 1;
    border: 0;
    background: #fff;
  }
  .preview-error {
    padding: 6px 10px;
    font-size: 12px;
    color: var(--danger);
    border-top: 1px solid var(--border);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .on {
    background: var(--row-alt);
  }
  .error {
    padding: 16px;
    color: var(--danger);
  }
</style>
