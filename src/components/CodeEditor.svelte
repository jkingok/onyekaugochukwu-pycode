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
  });

  onDestroy(() => {
    clearTimeout(lintTimer);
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
    {#if isCSharp}
      <button class="btn ghost small" onclick={() => editor?.getAction('editor.action.formatDocument')?.run()} title="Format the file (Shift+Alt+F)"><Icon name="format" size={13} /> Format</button>
      <button class="btn primary small" onclick={run} disabled={app.status !== 'ready'} title="Save and run in the terminal (F5)"><Icon name="play" size={12} /> Run</button>
    {/if}
  </div>
  {#if loadError}
    <div class="error">Could not open {relPath(path)}: {loadError}</div>
  {/if}
  <div class="editor" bind:this={host}></div>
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
  .editor {
    flex: 1;
    min-height: 0;
  }
  .error {
    padding: 16px;
    color: var(--danger);
  }
</style>
