// End-to-end tests for both builds, in real Chrome.
//   node scripts/test.mjs            (Chrome from CHROME_PATH or /usr/bin/google-chrome)
// 1. dist/pycode.html opened from disk (file://), the way students double-click it.
// 2. dist/ served over http, like GitHub Pages: service worker, isolation, offline.
import puppeteer from 'puppeteer-core';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, join, extname } from 'node:path';

mkdirSync('test-output', { recursive: true });
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const manifest = JSON.parse(readFileSync('vendor/packages/manifest.json', 'utf8'));
const hasPandas = Object.values(manifest.files).some((n) => /^pandas-/.test(String(n))) || Object.keys(manifest.files).some((f) => /^pandas-/.test(f));
const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok });
  if (!ok) failed++;
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${!ok && detail ? `\n      ${String(detail).slice(0, 600).replace(/\n/g, '\n      ')}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'], protocolTimeout: 900000 });

async function newPage(errors) {
  const p = await browser.newPage();
  await p.setViewport({ width: 1400, height: 900 });
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/favicon|manifest|ERR_FILE_NOT_FOUND|net::/.test(m.text()) && errors.push(m.text()));
  return p;
}
const ready = (p) => p.waitForFunction(() => window.pycode?.app.status === 'ready' && window.pycode.terminal.shell, { timeout: 180000 });
const termText = (p) => p.evaluate(() => window.pycode.terminal.shell.text());
async function waitTerm(p, re, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const t = await termText(p);
    if (re.test(t)) return t;
    await sleep(150);
  }
  return await termText(p);
}
async function typeTerm(p, text) {
  await p.evaluate(() => {
    window.pycode.app.panelOpen = true;
    window.pycode.app.panel = 'terminal';
  });
  await sleep(100);
  await p.focus('.xterm-helper-textarea');
  await p.keyboard.type(text, { delay: 5 });
  await p.keyboard.press('Enter');
}

/* ------------------------------------------------------------------ */
console.log('\nSingle file (file://)');
{
  const errors = [];
  const p = await newPage(errors);
  const t0 = Date.now();
  await p.goto('file://' + resolve('dist/pycode.html'));
  await ready(p);
  check(`starts (${((Date.now() - t0) / 1000).toFixed(1)}s)`, true);
  const stackSwitchingSupported = await p.evaluate(() => window.pycode.app.stackSwitchingSupported);
  check('browser compatibility warning matches the startup probe',
    (await p.$('.compat-banner') !== null) === !stackSwitchingSupported,
    `startup probe returned ${stackSwitchingSupported}`);
  await p.waitForFunction(() => window.pycode.app.tree['/workspace']?.some((f) => f.name === 'welcome.py'), { timeout: 20000 }).catch(() => {});
  const top = await p.evaluate(() => (window.pycode.app.tree['/workspace'] ?? []).map((f) => f.name));
  check('sample files are created', ['data', 'examples', 'notebooks', 'welcome.py'].every((n) => top.includes(n)), top);
  check('opens on the welcome page, no tabs', await p.evaluate(() => !!document.querySelector('.welcome') && window.pycode.app.tabs.length === 0));
  check('a fresh workspace does not show a backup reminder', await p.$('.backup-banner') === null);
  const leavePrompt = await p.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  check('a fresh workspace does not trigger the browser leave-site warning', !leavePrompt);

  await p.evaluate(() => window.pycode.app.writeFile('/workspace/backup-test.txt', 'original'));
  check('stored data changes show the backup reminder', await p.$('.backup-banner') !== null);
  const dirtyLeavePrompt = await p.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  check('workspace edits still trigger the browser leave-site warning', dirtyLeavePrompt);
  const backupPattern = /^pycode-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.zip$/;
  const previousBackups = new Set(readdirSync('test-output'));
  const downloads = await p.createCDPSession();
  await downloads.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: resolve('test-output') });
  await p.evaluate(() => window.pycode.app.downloadAll());
  await p.waitForFunction(() => !document.querySelector('.backup-banner'), { timeout: 30000 });
  let backupPath;
  for (let i = 0; i < 100; i++) {
    backupPath = readdirSync('test-output').filter((name) => backupPattern.test(name) && !previousBackups.has(name)).map((name) => resolve('test-output', name)).at(-1);
    if (backupPath) break;
    await sleep(100);
  }
  check('Download all creates a timestamped ZIP and clears the reminder', !!backupPath && existsSync(backupPath) && statSync(backupPath).size > 0);

  // Terminal: run a script that asks for input.
  await typeTerm(p, 'python welcome.py');
  let t = await waitTerm(p, /What is your name\?/);
  check('input() prompt appears in the terminal', /What is your name\?/.test(t), t);
  await p.keyboard.type('Ada');
  await p.keyboard.press('Enter');
  t = await waitTerm(p, /5 squared is 25/);
  check('script output after input', /Hello, Ada!/.test(t) && /5 squared is 25/.test(t), t);

  await typeTerm(p, 'ls');
  t = await waitTerm(p, /welcome\.py[\s\S]*\$ $/);
  check('ls', /notebooks/.test(t.split('$ ls').pop() ?? ''), t);
  await typeTerm(p, 'echo hello from pycode > note.txt && cat note.txt');
  t = await waitTerm(p, /cat note\.txt\s*\n.*hello from pycode/);
  check('echo > file, &&, cat', /cat note\.txt\s*\nhello from pycode/.test(t), t);
  await typeTerm(p, 'pip list');
  t = await waitTerm(p, /packages\. "ready"/);
  const listed = t.split('$ pip list').pop();
  check('pip list shows bundled packages before they are imported', /micropip\s+\S+\s+ready/.test(listed) && (!hasPandas || /pandas\s+\S+\s+ready/.test(listed)), listed);
  await typeTerm(p, 'pip list --all | grep -i sympy');
  t = await waitTerm(p, /sympy\s+\S+\s+downloads when imported/i, 20000);
  check('pip list --all includes downloadable packages', /sympy\s+\S+\s+downloads when imported/i.test(t), t.slice(-400));
  await typeTerm(p, 'python -c "import sys; print(sys.version_info[:2])"');
  t = await waitTerm(p, /\(3, \d+\)/);
  check('python -c', /\(3, \d+\)/.test(t), t);
  if (manifest.single.some((f) => /^atomicwrites-/.test(f))) {
    await typeTerm(p, 'cd examples && pytest -q');
    t = await waitTerm(p, /\d+ passed/, 120000);
    check('pytest runs the example tests', /\d+ passed/.test(t), t.slice(-800));
  } else {
    console.log('  - pytest not fully bundled here; skipping the pytest test');
    await typeTerm(p, 'cd examples');
  }
  await typeTerm(p, 'python -c "1/0"');
  t = await waitTerm(p, /ZeroDivisionError/);
  check('tracebacks show without pycode internals', /ZeroDivisionError/.test(t) && !/_pycode|pycode-kernel|pyodide/.test(t.split('1/0"').pop()), t.slice(-600));
  await typeTerm(p, 'cd ..');

  // Git: commits, a practice remote in the browser, a clone, push/pull and a merge conflict.
  {
    // shell.run returns null while an earlier typed command is still running; wait for it.
    const sh = async (c) => {
      for (let i = 0; i < 200; i++) {
        const code = await p.evaluate((c) => window.pycode.terminal.shell.run(c), c);
        if (code !== null) return code;
        await sleep(100);
      }
      return null;
    };
    const write = (path, text) => p.evaluate(([a, b]) => window.pycode.python.call('write', a, b), [path, text]);
    for (const c of ['git config --global user.name "Ada Student"', 'git config --global user.email ada@example.com', 'mkdir gitdemo', 'cd gitdemo', 'git init']) await sh(c);
    await write('/workspace/gitdemo/app.py', 'print("v1")\n');
    for (const c of ['git add app.py', 'git commit -m "First version"', 'git init --bare ~/.remotes/demo.git', 'git remote add origin ~/.remotes/demo.git', 'git push -u origin main', 'git clone ~/.remotes/demo.git ~/gitmate']) await sh(c);
    t = await termText(p);
    check('git: commit, push to an in-browser remote and clone it', /\(root-commit\) [0-9a-f]{7}\] First version/.test(t) && /\* \[new branch\]\s+main -> main/.test(t) && /Cloning into/.test(t), t.slice(-800));
    await write('/workspace/gitmate/app.py', 'print("teammate")\n');
    for (const c of ['cd ~/gitmate', 'git commit -am "Teammate change"', 'git push', 'cd ~/gitdemo']) await sh(c);
    await write('/workspace/gitdemo/app.py', 'print("mine")\n');
    await sh('git commit -am "My change"');
    const rejected = await sh('git push');
    const pulled = await sh('git pull');
    const conflict = await p.evaluate(() => window.pycode.python.call('read', '/workspace/gitdemo/app.py'));
    check('git: push is rejected until you pull, and pull shows a merge conflict', rejected === 1 && pulled === 1 && /<<<<<<< main[\s\S]*=======[\s\S]*>>>>>>> origin\/main/.test(conflict), conflict);
    await write('/workspace/gitdemo/app.py', 'print("both")\n');
    for (const c of ['git add app.py', 'git commit']) await sh(c);
    const pushed = await sh('git push');
    await sh('git log --oneline');
    t = await termText(p);
    check('git: resolve, commit the merge and push', pushed === 0 && /Merge remote-tracking branch 'origin\/main'/.test(t.split('git log --oneline').pop()), t.slice(-600));
    await p.click('button[title="Source Control (Git)"]');
    await p.waitForSelector('.scm .graph li');
    const scm = await p.evaluate(() => document.querySelector('.scm')?.textContent ?? '');
    check('Source Control pane shows the repository and its history', /Merge remote-tracking/.test(scm) && /Teammate change/.test(scm), scm.slice(0, 400));
    await p.click('button[title="Explorer"]');
    await sh('cd ~');
  }

  // Script editor: open, IntelliSense, lint, Run button.
  await p.evaluate(() => window.pycode.python.call('write', '/workspace/demo.py', 'import json\n\nimport os\nprint(undefined_name)\n'));
  await p.evaluate(() => window.pycode.app.refreshAll());
  await p.evaluate(() => window.pycode.app.open('/workspace/demo.py'));
  await p.waitForSelector('.view:not(.hidden) .monaco-editor', { timeout: 30000 });
  await sleep(2500);
  const problems = await p.evaluate(() => JSON.parse(JSON.stringify(window.pycode.app.problems['/workspace/demo.py'] ?? [])));
  check('Ruff finds problems (F401 unused import, F821 undefined name)', problems.some((x) => x.code === 'F821') && problems.some((x) => x.code === 'F401'), JSON.stringify(problems));
  await p.click('.view:not(.hidden) .monaco-editor .view-lines');
  await p.keyboard.down('Control');
  await p.keyboard.press('End');
  await p.keyboard.up('Control');
  await p.keyboard.type('json.du', { delay: 30 });
  let suggest = '';
  for (let i = 0; i < 60 && !/dumps/.test(suggest); i++) {
    await sleep(250);
    if (i === 20) {
      await p.keyboard.down('Control');
      await p.keyboard.press('Space');
      await p.keyboard.up('Control');
    }
    suggest = await p.evaluate(() => document.querySelector('.view:not(.hidden) .suggest-widget')?.textContent ?? '');
  }
  check('IntelliSense suggests json.dumps', /dumps/.test(suggest), suggest);
  await p.keyboard.press('Escape');
  await p.evaluate(() => window.pycode.python.call('write', '/workspace/demo.py', 'print("ran", 6 * 7)\n'));
  await p.evaluate(() => (window.pycode.app.fileChanged = (window.pycode.app.fileChanged || 0) + 1));
  await sleep(800);
  await p.click('.view:not(.hidden) .monaco-editor .view-lines');
  await p.keyboard.press('F5');
  t = await waitTerm(p, /ran 42/);
  check('F5 runs the file in the terminal', /ran 42/.test(t), t.slice(-400));

  // Notebook: run all, inline input, variables.
  const nb = {
    nbformat: 4, nbformat_minor: 5, metadata: { kernelspec: { name: 'python3', display_name: 'Python 3' } },
    cells: [
      { cell_type: 'markdown', id: 'm1', metadata: {}, source: '# Test notebook' },
      { cell_type: 'code', id: 'c1', metadata: {}, execution_count: null, outputs: [], source: 'x = 21\nx * 2' },
      { cell_type: 'code', id: 'c2', metadata: {}, execution_count: null, outputs: [], source: 'name = input("Name? ")\nprint(name.upper())' },
      { cell_type: 'code', id: 'c3', metadata: {}, execution_count: null, outputs: [], source: 'class T:\n    def _repr_html_(self):\n        return "<b class=rich>rich html</b>"\nT()' },
    ],
  };
  await p.evaluate((s) => window.pycode.python.call('write', '/workspace/test.ipynb', s), JSON.stringify(nb));
  await p.evaluate(() => window.pycode.app.refreshAll());
  await p.evaluate(() => window.pycode.app.open('/workspace/test.ipynb'));
  await p.waitForSelector('.view:not(.hidden) .monaco-editor', { timeout: 30000 });
  await sleep(1000);
  const rendered = await p.evaluate(() => document.querySelector('.view:not(.hidden) h1')?.textContent);
  check('markdown cells render', rendered === 'Test notebook', rendered);
  const runAll = await p.evaluateHandle(() => [...document.querySelectorAll('.view:not(.hidden) button')].find((b) => /Run all/.test(b.textContent)));
  await runAll.click();
  await p.waitForSelector('.view:not(.hidden) form.input input', { timeout: 60000 }).catch(() => {});
  const inp = await p.$('.view:not(.hidden) form.input input');
  check('input() shows a box under the cell', !!inp);
  if (inp) {
    await inp.type('bob');
    await p.keyboard.press('Enter');
  }
  await p.waitForFunction(() => /rich html/.test(document.querySelector('.view:not(.hidden)')?.textContent ?? ''), { timeout: 60000 }).catch(() => {});
  const nbText = await p.evaluate(() => document.querySelector('.view:not(.hidden)').innerText);
  check('cell results: last expression shown', /\b42\b/.test(nbText), nbText.slice(0, 600));
  check('cell results: printed output after input', /BOB/.test(nbText), nbText.slice(0, 600));
  check('cell results: rich HTML output', await p.evaluate(() => !!document.querySelector('.view:not(.hidden) b.rich')));
  const vars = await p.evaluate(() => window.pycode.python.call('variables', '/workspace/test.ipynb'));
  check('variables panel data', vars.some((v) => v.name === 'x' && /21/.test(v.value)), JSON.stringify(vars));
  await sleep(2000); // autosave
  const saved = JSON.parse(await p.evaluate(() => window.pycode.python.call('read', '/workspace/test.ipynb')));
  check('notebook saves outputs in .ipynb format', saved.cells[1].outputs?.some((o) => o.output_type === 'execute_result' && /42/.test([].concat(o.data['text/plain']).join(''))), JSON.stringify(saved.cells[1]).slice(0, 400));

  // Completions inside a notebook know the notebook's variables.
  const comp = await p.evaluate(() => window.pycode.python.call('complete', 'name.up', 1, 7, null, '/workspace/test.ipynb'));
  check('notebook completions use live variables', comp.some((c) => c.label === 'upper'), JSON.stringify(comp.slice(0, 5)));

  if (hasPandas) {
    await p.evaluate(() => window.pycode.app.open('/workspace/notebooks/01_pandas_basics.ipynb'));
    await sleep(1500);
    const run = await p.evaluateHandle(() => [...document.querySelectorAll('.view:not(.hidden) button')].find((b) => /Run all/.test(b.textContent)));
    await run.click();
    await p.waitForFunction(() => window.pycode.app.busy === false && document.querySelectorAll('.view:not(.hidden) .outputs img').length > 0, { timeout: 240000 }).catch(() => {});
    const r = await p.evaluate(() => ({
      tables: document.querySelectorAll('.view:not(.hidden) .outputs table').length,
      imgs: document.querySelectorAll('.view:not(.hidden) .outputs img').length,
      errs: [...document.querySelectorAll('.view:not(.hidden) .outputs .error')].map((e) => e.textContent.slice(0, 300)),
    }));
    check('pandas notebook: tables, a chart and no errors', r.tables > 0 && r.imgs > 0 && r.errs.length === 0, JSON.stringify(r));
    await p.screenshot({ path: 'test-output/pandas.png' });
  } else {
    console.log('  - pandas not bundled here; skipping the pandas notebook test');
  }

  // Files survive a reload.
  await sleep(1500);
  // There is now a dialog blocking us for being dirty
  p.once('dialog', async (dialog) => {
    await dialog.accept();
  });
  await p.reload();
  await ready(p);
  const after = await p.evaluate(() => window.pycode.app.tree['/workspace'].map((f) => f.name));
  check('files persist after reload', after.includes('demo.py') && after.includes('test.ipynb') && after.includes('note.txt'), after);
  check('open tabs are restored', await p.evaluate(() => window.pycode.app.tabs.some((t) => t.path.endsWith('test.ipynb'))));
  check('no page errors', errors.length === 0, errors.join('\n'));

  await p.evaluate(() => window.pycode.app.writeFile('/workspace/backup-test.txt', 'modified'));
  const backupBytes = Array.from(readFileSync(backupPath));
  const reload = p.waitForNavigation({ timeout: 30000 });
  const restoreResult = await p.evaluate(async (bytes) => {
    const confirmations = [];
    window.confirm = (message) => (confirmations.push(message), true);
    await window.pycode.app.restoreBackup(new File([new Uint8Array(bytes)], 'backup.zip', { type: 'application/zip' }));
    return confirmations;
  }, backupBytes);
  await reload;
  await ready(p);
  const restoredContent = await p.evaluate(() => window.pycode.python.call('read', '/workspace/backup-test.txt'));
  check('restoring a backup warns before replacing a non-empty workspace', restoreResult.length === 1 && /replace all files/.test(restoreResult[0]));
  check('restoring a backup replaces workspace files and reloads', restoredContent === 'original');
  await p.close();
}

/* ------------------------------------------------------------------ */
console.log('\nWeb build over http (like GitHub Pages)');
{
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.ttf': 'font/ttf' };
  const server = createServer((req, res) => {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = join('dist', path);
    if (!existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  }).listen(0);
  const url = `http://localhost:${server.address().port}/`;
  const errors = [];
  const p = await newPage(errors);
  await p.goto(url);
  // The first visit reloads once when the service worker takes over.
  await p.waitForFunction(() => crossOriginIsolated === true, { timeout: 120000 }).catch(() => {});
  await ready(p);
  check('service worker makes the page cross-origin isolated', await p.evaluate(() => crossOriginIsolated && !!navigator.serviceWorker.controller));
  check('web app manifest is linked', await p.evaluate(() => !!document.querySelector('link[rel=manifest]')));
  await typeTerm(p, 'python -c "print(sum(range(10)))"');
  let t = await waitTerm(p, /^45$/m);
  check('runs Python over http', /^45$/m.test(t), t);

  // Polars, DuckDB and pyarrow (bundled in the hosted app).
  const hasPkg = (n) => Object.keys(manifest.files).some((f) => f.toLowerCase().startsWith(n + '-'));
  if (hasPkg('polars') && hasPkg('duckdb') && hasPkg('pyarrow')) {
    const code = [
      'import polars as pl, duckdb, pyarrow as pa, pandas as pd',
      'df = pl.read_csv("data/orders.csv")',
      'print("polars", df.height, df.columns[0])',
      'print("polars-groupby", df.group_by(df.columns[1]).len().height > 0)',
      'con = duckdb.connect()',
      'print("duckdb", con.sql("select count(*) from read_csv_auto(\'data/orders.csv\')").fetchone()[0] == df.height)',
      'print("duckdb-on-polars", con.sql("select count(*) as n from df").pl()["n"][0] == df.height)',
      'def t(name, f):',
      '    try:',
      '        r = f(); print("PQ", name, "OK", r)',
      '    except BaseException as e:',
      '        print("PQ", name, "FAIL", type(e).__name__, str(e).splitlines()[0][:150] if str(e) else "")',
      't("pl-write-native", lambda: df.write_parquet("a.parquet"))',
      't("pl-roundtrip", lambda: pl.read_parquet("a.parquet").equals(df))',
      't("pl-write-pyarrow", lambda: df.write_parquet("b.parquet", use_pyarrow=True))',
      't("pl-read", lambda: pl.read_parquet("b.parquet").height)',
      't("pl-scan", lambda: pl.scan_parquet("b.parquet").select(pl.len()).collect().item())',
      't("pl-sink", lambda: df.lazy().sink_parquet("c.parquet"))',
      't("pd-read", lambda: len(pd.read_parquet("b.parquet")))',
      't("pd-write", lambda: df.to_pandas().to_parquet("d.parquet"))',
      't("duck-read", lambda: con.sql("select count(*) from \'b.parquet\'").fetchone()[0])',
      't("duck-write", lambda: con.sql("copy (select * from df) to \'e.parquet\' (format parquet)"))',
      't("pl-write-csv", lambda: df.write_csv("f.csv"))',
      't("pl-lazy-csv", lambda: pl.scan_csv("data/orders.csv").select(pl.len()).collect().item())',
      'lo = pl.scan_csv("data/orders.csv"); li = pl.scan_csv("data/order_items.csv")',
      'q = lo.filter(pl.col("order_id") > 10).join(li, on="order_id").group_by("order_id").agg(pl.len().alias("n")).sort("n", descending=True)',
      't("lazy-join-groupby", lambda: q.collect().height)',
      't("lazy-explain", lambda: "FILTER" in q.explain() or "SELECTION" in q.explain() or len(q.explain()) > 0)',
      't("lazy-streaming", lambda: q.collect(engine="streaming").height)',
      't("lazy-sink-csv", lambda: lo.sink_csv("g.csv"))',
      't("lazy-sink-ndjson", lambda: lo.sink_ndjson("g.ndjson"))',
      't("lazy-scan-ndjson", lambda: pl.scan_ndjson("g.ndjson").select(pl.len()).collect().item())',
      't("lazy-head-fetch", lambda: lo.head(5).collect().height)',
      't("lazy-from-df", lambda: df.lazy().with_columns((pl.col("order_id") * 2).alias("x")).select(pl.col("x").sum()).collect().item())',
      't("lazy-collect-all", lambda: [f.height for f in pl.collect_all([lo, li])])',
      't("lazy-sql", lambda: pl.SQLContext(orders=lo).execute("select count(*) as n from orders", eager=True)["n"][0])',
      't("lazy-schema", lambda: len(lo.collect_schema()))',
      't("lazy-scan-parquet-filter", lambda: pl.scan_parquet("b.parquet").filter(pl.col("order_id") < 100).collect().height)',
      't("lazy-profile", lambda: q.profile()[0].height)',
      't("lazy-df-join", lambda: df.lazy().join(pl.read_csv("data/order_items.csv").lazy(), on="order_id").group_by("order_id").agg(pl.len()).collect().height)',
      't("lazy-glob", lambda: pl.scan_csv("data/order*.csv").select(pl.len()).collect().item())',
      't("lazy-sink-parquet-scan", lambda: (lo.sink_parquet("h.parquet"), pl.scan_parquet("h.parquet").collect().equals(lo.collect()))[1])',
      't("lazy-streaming-flag", lambda: lo.select(pl.len()).collect(engine="streaming").item())',
      't("ipc-roundtrip", lambda: (df.write_ipc("i.arrow"), pl.read_ipc("i.arrow").equals(df), pl.scan_ipc("i.arrow").collect().height)[1:])',
      't("json-roundtrip", lambda: (df.write_json("j.json"), pl.read_json("j.json").height)[1])',
      't("ndjson-roundtrip", lambda: (df.write_ndjson("k.ndjson"), pl.read_ndjson("k.ndjson").height)[1])',
      'print("PQ done")',
    ].join('\n');
    await p.evaluate((c) => window.pycode.python.call('write', '/workspace/dfcheck.py', c), code);
    const t0 = Date.now();
    await typeTerm(p, 'python dfcheck.py');
    let out = await waitTerm(p, /PQ done|Error/, 240000);
    out = out.split('$ python dfcheck.py').pop();
    check(`Polars reads CSV and groups (${((Date.now() - t0) / 1000).toFixed(1)}s incl. loading)`, /polars \d+ /.test(out) && /polars-groupby True/.test(out), out);
    check('DuckDB queries CSV files and Polars DataFrames', /duckdb True/.test(out) && /duckdb-on-polars True/.test(out), out);
    console.log(out.split('\n').filter((l) => l.startsWith('PQ')).map((l) => '      ' + l).join('\n'));
    check('Polars Parquet: write_parquet, read_parquet, scan_parquet, sink_parquet', ['pl-write-native', 'pl-roundtrip', 'pl-write-pyarrow', 'pl-read', 'pl-scan', 'pl-sink'].every((n) => new RegExp(`PQ ${n} OK`).test(out)), out);
    const lazyNames = ['lazy-df-join', 'lazy-glob', 'lazy-sink-parquet-scan', 'lazy-streaming-flag', 'ipc-roundtrip', 'json-roundtrip', 'ndjson-roundtrip', 'lazy-join-groupby', 'lazy-explain', 'lazy-streaming', 'lazy-sink-csv', 'lazy-sink-ndjson', 'lazy-scan-ndjson', 'lazy-head-fetch', 'lazy-from-df', 'lazy-collect-all', 'lazy-sql', 'lazy-schema', 'lazy-scan-parquet-filter', 'lazy-profile'];
    const lazyFailed = lazyNames.filter((n) => !new RegExp(`PQ ${n} OK`).test(out));
    check('Polars LazyFrames: scans, joins, streaming flag, sinks, IPC/JSON/NDJSON', !lazyFailed.length, 'failed: ' + lazyFailed.join(', '));
    check('Parquet with pandas and DuckDB', ['pd-read', 'pd-write', 'duck-read', 'duck-write'].every((n) => new RegExp(`PQ ${n} OK`).test(out)), out);
    // Without "parquet" in the code, pyarrow isn't preloaded: it must load on demand (JSPI).
    await p.evaluate(() => window.pycode.python.call('write', '/workspace/lazy.py', 'import polars as pl\nfmt = "par" + "quet"\nr = getattr(pl, "read_" + fmt)("b." + fmt)\nprint("ondemand", r.height)\n'));
    await typeTerm(p, 'python lazy.py');
    const od = (await waitTerm(p, /\$ python lazy\.py[\s\S]*(ondemand \d+|Error)/, 120000)).split('$ python lazy.py').pop();
    check('pyarrow loads on demand for Polars Parquet', /ondemand 650/.test(od), od.slice(-500));
  } else {
    console.log('  - Polars/DuckDB/pyarrow not bundled here; skipping their tests');
  }

  // Ctrl+C interrupts a busy loop without restarting Python.
  await p.evaluate(() => window.pycode.python.call('runCell', '/workspace/x.ipynb', 'kept = 7', 'cell:k'));
  await typeTerm(p, 'python -c "while True: pass"');
  await sleep(1500);
  await p.keyboard.down('Control');
  await p.keyboard.press('c');
  await p.keyboard.up('Control');
  t = await waitTerm(p, /KeyboardInterrupt/, 20000);
  check('Ctrl+C stops a running program', /KeyboardInterrupt/.test(t), t.slice(-400));
  const kept = await p.evaluate(() => window.pycode.python.call('variables', '/workspace/x.ipynb'));
  check('…and keeps Python running (no restart)', kept.some((v) => v.name === 'kept'), JSON.stringify(kept));

  // Offline: wait for the precache, then reload with the network off.
  await p.evaluate(async () => {
    const keys = await caches.keys();
    const c = await caches.open(keys.find((k) => k.startsWith('pycode-')));
    for (let i = 0; i < 100 && (await c.keys()).length < 20; i++) await new Promise((r) => setTimeout(r, 300));
  });
  await p.setOfflineMode(true);
  // There is now a dialog blocking us for being dirty
  p.once('dialog', async (dialog) => {
    await dialog.accept();
  });
  await p.reload();
  await ready(p).catch(() => {});
  check('works offline after the first visit', await p.evaluate(() => window.pycode?.app.status === 'ready'));
  await p.setOfflineMode(false);
  const dl = await fetch(url + 'pycode.html', { method: 'HEAD' }).catch(() => null);
  check('pycode.html download is published', dl?.ok === true);
  check('no page errors', errors.length === 0, errors.join('\n'));
  await p.close();
  server.close();
}

await browser.close();
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
