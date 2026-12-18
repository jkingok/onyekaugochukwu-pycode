<script lang="ts">
  import Icon from './Icon.svelte';
  import { app, ROOT } from '../state.svelte';

  const sample = `${ROOT}/welcome.cs`;
  const hasSample = $derived(!!app.tree[ROOT]?.some((f) => f.name === 'welcome.cs'));
  const menu = `${ROOT}/examples/menu.cs`;
  const hasMenu = $derived(!!app.tree[ROOT]?.some((f) => f.name === 'examples'));
</script>

<div class="welcome">
  <header>
    <svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true"><path d="M32 4l24.2 14v28L32 60 7.8 46V18z" fill="#9b4dca" /><path d="M32 4l24.2 14L32 32 7.8 18z" fill="#b36ae0" /><path d="M32 32l24.2-14v28L32 60z" fill="#7d32ad" /><text x="31" y="41.5" text-anchor="middle" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-weight="700" font-size="22" fill="#fff">C#</text></svg>
    <div>
      <h1>csharpcode</h1>
      <p>C# in your browser. Programs, a terminal and interactive C#, with the real C# compiler: nothing to install, and your files stay on this computer.</p>
    </div>
  </header>

  <div class="cards">
    <button class="card" onclick={() => app.newFile(ROOT, 'untitled.cs')}>
      <span class="ci py"><Icon name="csharp" size={22} /></span>
      <span class="ct">New C# file</span>
      <span class="cd">Write a program, then press Run (F5). Output appears in the terminal.</span>
    </button>
    {#if hasSample}
      <button class="card" onclick={() => app.open(sample)}>
        <span class="ci nb"><Icon name="play" size={22} /></span>
        <span class="ct">Open the welcome program</span>
        <span class="cd">A first program that asks for your name with Console.ReadLine.</span>
      </button>
    {/if}
    {#if hasMenu}
      <button class="card" onclick={() => app.open(menu)}>
        <span class="ci data"><Icon name="terminal" size={22} /></span>
        <span class="ct">Open the arrow-key menu</span>
        <span class="cd">Console.ReadKey, colours and the cursor in the terminal.</span>
      </button>
    {/if}
  </div>

  <section class="tips">
    <h2>Good to know</h2>
    <ul>
      <li><kbd>F5</kbd> runs the current file · <kbd>Ctrl</kbd>+<kbd>`</kbd> shows the terminal · <kbd>Ctrl</kbd>+<kbd>C</kbd> in the terminal stops a program</li>
      <li>Suggestions appear as you type. Hover over a name for its help, or press <kbd>Ctrl</kbd>+<kbd>Space</kbd>.</li>
      <li>Errors and warnings are underlined as you type, straight from the C# compiler.</li>
      <li>In the terminal: <code>dotnet run file.cs</code>, <code>dotnet test</code>, <code>dotnet add package name</code>, <code>csharp</code>, <code>ls</code>, <code>cd</code>… Type <code>help</code> for the list.</li>
      <li>Files in the same folder without top-level statements (classes, records) are compiled with the file you run.</li>
    </ul>
  </section>
</div>

<style>
  .welcome {
    max-width: 900px;
    margin: 0 auto;
    padding: 56px 32px 40px;
  }
  header {
    display: flex;
    gap: 18px;
    align-items: center;
    margin-bottom: 32px;
  }
  h1 {
    font-size: 34px;
    margin: 0;
    letter-spacing: -0.02em;
  }
  header p {
    margin: 4px 0 0;
    color: var(--text-dim);
    font-size: 15.5px;
    line-height: 1.5;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
    gap: 14px;
  }
  .card {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    text-align: left;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 18px;
    color: var(--text);
    font: inherit;
    cursor: pointer;
    transition:
      border-color 0.15s,
      transform 0.15s;
  }
  .card:hover {
    border-color: var(--accent);
    transform: translateY(-2px);
  }
  .ci {
    width: 40px;
    height: 40px;
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--row-hover);
  }
  .ci.py {
    color: #f5c542;
  }
  .ci.nb {
    color: #f0883e;
  }
  .ci.data {
    color: #3fb27f;
  }
  .ct {
    font-weight: 600;
    font-size: 15px;
  }
  .cd {
    color: var(--text-dim);
    font-size: 13px;
    line-height: 1.5;
  }
  .tips {
    margin-top: 34px;
    padding-top: 18px;
    border-top: 1px solid var(--border);
  }
  h2 {
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--text-dim);
    margin: 0 0 10px;
  }
  ul {
    margin: 0;
    padding-left: 18px;
    color: var(--text-dim);
    font-size: 13.5px;
    line-height: 2;
  }
  kbd {
    font-family: var(--mono);
    font-size: 11.5px;
    border: 1px solid var(--border);
    border-bottom-width: 2px;
    border-radius: 4px;
    padding: 0 5px;
    background: var(--input-bg);
  }
  code {
    font-family: var(--mono);
    font-size: 12.5px;
    background: var(--input-bg);
    padding: 1px 5px;
    border-radius: 4px;
  }
</style>
