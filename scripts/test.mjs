// End-to-end tests for both builds, in real Chrome.
//   node scripts/test.mjs            (Chrome from CHROME_PATH or /usr/bin/google-chrome)
// 1. dist/csharpcode.html opened from disk (file://), the way students double-click it.
// 2. dist/ served over http, like GitHub Pages: service worker, isolation, offline.
import puppeteer from 'puppeteer-core';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, join, extname } from 'node:path';

mkdirSync('test-output', { recursive: true });
const chrome = process.env.CHROME_PATH || (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : '/opt/pw-browsers/chromium');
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
  // Roslyn's workspace logs a harmless PlatformNotSupportedException (it asks for the
  // current process) to the console the first time IntelliSense runs: ignore that one.
  let roslynNoise = false;
  p.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/^Unhandled Exception:|Process is not supported|DefaultPersistentStorage/.test(text)) return void (roslynNoise = true);
    if (!text.trim() || (roslynNoise && /^\s+at /.test(text))) return;
    roslynNoise = false;
    if (!/favicon|manifest|ERR_FILE_NOT_FOUND|net::/.test(text)) errors.push(text);
  });
  return p;
}
const ready = (p) => p.waitForFunction(() => window.csharpcode?.app.status === 'ready' && window.csharpcode.terminal.shell, { timeout: 180000 });
const termText = (p) => p.evaluate(() => window.csharpcode.terminal.shell.text());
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
    window.csharpcode.app.panelOpen = true;
    window.csharpcode.app.panel = 'terminal';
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
  await p.goto('file://' + resolve('dist/csharpcode.html'));
  await ready(p);
  check(`starts (${((Date.now() - t0) / 1000).toFixed(1)}s)`, true);
  await p.waitForFunction(() => window.csharpcode.app.tree['/workspace']?.some((f) => f.name === 'welcome.cs'), { timeout: 20000 }).catch(() => {});
  const top = await p.evaluate(() => (window.csharpcode.app.tree['/workspace'] ?? []).map((f) => f.name));
  check('sample files are created', ['data', 'examples', 'welcome.cs'].every((n) => top.includes(n)), top);
  check('opens on the welcome page, no tabs', await p.evaluate(() => !!document.querySelector('.welcome') && window.csharpcode.app.tabs.length === 0));
  check('a fresh workspace does not show a backup reminder', await p.$('.backup-banner') === null);
  const leavePrompt = await p.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  check('a fresh workspace does not trigger the browser leave-site warning', !leavePrompt);

  await p.evaluate(() => window.csharpcode.app.writeFile('/workspace/backup-test.txt', 'original'));
  check('stored data changes show the backup reminder', await p.$('.backup-banner') !== null);
  const dirtyLeavePrompt = await p.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  check('workspace edits still trigger the browser leave-site warning', dirtyLeavePrompt);
  const backupPattern = /^csharpcode-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.zip$/;
  const previousBackups = new Set(readdirSync('test-output'));
  const downloads = await p.createCDPSession();
  await downloads.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: resolve('test-output') });
  await p.evaluate(() => window.csharpcode.app.downloadAll());
  await p.waitForFunction(() => !document.querySelector('.backup-banner'), { timeout: 30000 });
  let backupPath;
  for (let i = 0; i < 100; i++) {
    backupPath = readdirSync('test-output').filter((name) => backupPattern.test(name) && !previousBackups.has(name)).map((name) => resolve('test-output', name)).at(-1);
    if (backupPath) break;
    await sleep(100);
  }
  check('Download all creates a timestamped ZIP and clears the reminder', !!backupPath && existsSync(backupPath) && statSync(backupPath).size > 0);

  // Terminal. The single file can't pause for Console.ReadLine (no SharedArrayBuffer), and says so.
  await typeTerm(p, 'dotnet run welcome.cs');
  let t = await waitTerm(p, /hosted csharpcode site|What is your name\?[\s\S]*\$ $/);
  check('console input explains it needs the hosted site', /hosted csharpcode site/.test(t), t.slice(-400));

  await typeTerm(p, 'ls');
  t = await waitTerm(p, /welcome\.cs[\s\S]*\$ $/);
  check('ls', /examples/.test(t.split('$ ls').pop() ?? ''), t);
  await typeTerm(p, 'echo hello from csharpcode > note.txt && cat note.txt');
  t = await waitTerm(p, /cat note\.txt\s*\n.*hello from csharpcode/);
  check('echo > file, &&, cat', /cat note\.txt\s*\nhello from csharpcode/.test(t), t);
  await typeTerm(p, 'dotnet --version');
  t = await waitTerm(p, /--version\s*\n10\.\d+/);
  check('dotnet --version', /--version\s*\n10\.\d+/.test(t), t.slice(-300));
  await typeTerm(p, 'dotnet run examples/revenue.cs');
  t = await waitTerm(p, /Computers\s+#+/, 120000);
  check('dotnet run reads data files and prints', /Computers\s+#+/.test(t), t.slice(-600));
  await typeTerm(p, 'cd examples/shapes && dotnet run');
  t = await waitTerm(p, /The biggest is/, 60000);
  check('dotnet run builds a folder of .cs files', /The biggest is the square/.test(t), t.slice(-400));
  await typeTerm(p, 'cd ../.. && dotnet test examples/stats');
  t = await waitTerm(p, /Passed!|Failed!/, 60000);
  check('dotnet test runs the xUnit-style example tests', /Passed!  - Failed: 0, Passed: 5/.test(t), t.slice(-800));
  await p.evaluate(() => window.csharpcode.app.writeFile('/workspace/boom.cs', 'Console.WriteLine("before");\nint[] a = new int[2];\nConsole.WriteLine(a[5]);\n'));
  await typeTerm(p, 'dotnet run boom.cs');
  t = await waitTerm(p, /Unhandled exception[\s\S]*\$ $/);
  check('exceptions show like dotnet run, with line numbers', /IndexOutOfRangeException/.test(t) && /boom\.cs:line 3/.test(t) && !/CSharpCode\./.test(t.split('boom.cs').pop()), t.slice(-600));
  await p.evaluate(() => window.csharpcode.app.writeFile('/workspace/async.cs', 'var n = await Task.Run(() => 20);\nawait Task.Delay(50);\nConsole.WriteLine($"async {n + 22}");\n'));
  await typeTerm(p, 'dotnet run async.cs');
  t = await waitTerm(p, /\$ dotnet run async\.cs[\s\S]*\$\s*$/);
  check('async top-level programs (await Task.Run, Task.Delay)', /^async 42$/m.test(t), t.slice(-400));
  await p.evaluate(() => window.csharpcode.app.writeFile('/workspace/bad.cs', 'Console.WriteLine(nope)\n'));
  await typeTerm(p, 'dotnet run bad.cs');
  t = await waitTerm(p, /Build failed[\s\S]*\$ $/);
  check('compile errors look like the dotnet CLI', /bad\.cs\(1,19\): error CS0103/.test(t), t.slice(-400));

  // Script editor: open, diagnostics, IntelliSense, Run button.
  await p.evaluate(() => window.csharpcode.dotnet.call('write', '/workspace/demo.cs', 'var list = new List<int>();\nConsole.WriteLine(undefinedName);\n'));
  await p.evaluate(() => window.csharpcode.app.refreshAll());
  await p.evaluate(() => window.csharpcode.app.open('/workspace/demo.cs'));
  await p.waitForSelector('.view:not(.hidden) .monaco-editor', { timeout: 30000 });
  let problems = [];
  for (let i = 0; i < 60 && !problems.some((x) => x.code === 'CS0103'); i++) {
    await sleep(500);
    problems = await p.evaluate(() => JSON.parse(JSON.stringify(window.csharpcode.app.problems['/workspace/demo.cs'] ?? [])));
  }
  check('Roslyn finds problems (CS0103 undefined name)', problems.some((x) => x.code === 'CS0103'), JSON.stringify(problems));
  await p.click('.view:not(.hidden) .monaco-editor .view-lines');
  await p.keyboard.down('Control');
  await p.keyboard.press('End');
  await p.keyboard.up('Control');
  await p.keyboard.type('list.Ad', { delay: 30 });
  let suggest = '';
  for (let i = 0; i < 60 && !/AddRange/.test(suggest); i++) {
    await sleep(250);
    if (i === 20) {
      await p.keyboard.down('Control');
      await p.keyboard.press('Space');
      await p.keyboard.up('Control');
    }
    suggest = await p.evaluate(() => document.querySelector('.view:not(.hidden) .suggest-widget')?.textContent ?? '');
  }
  check('IntelliSense suggests list.AddRange', /AddRange/.test(suggest), suggest);
  await p.keyboard.press('Escape');
  await sleep(2000); // let the editor autosave what was typed, then replace the file
  await p.evaluate(() => window.csharpcode.dotnet.call('write', '/workspace/demo.cs', 'Console.WriteLine($"ran {6 * 7}");\n'));
  await p.evaluate(() => (window.csharpcode.app.fileChanged = (window.csharpcode.app.fileChanged || 0) + 1));
  await sleep(800);
  await p.click('.view:not(.hidden) .monaco-editor .view-lines');
  await p.keyboard.press('F5');
  t = await waitTerm(p, /ran 42/);
  check('F5 runs the file in the terminal', /ran 42/.test(t), t.slice(-400));

  // Files survive a reload.
  await sleep(1500);
  // There is now a dialog blocking us for being dirty
  p.once('dialog', async (dialog) => {
    await dialog.accept();
  });
  await p.reload();
  await ready(p);
  const after = await p.evaluate(() => window.csharpcode.app.tree['/workspace'].map((f) => f.name));
  check('files persist after reload', after.includes('demo.cs') && after.includes('note.txt'), after);
  check('open tabs are restored', await p.evaluate(() => window.csharpcode.app.tabs.some((t) => t.path.endsWith('demo.cs'))));
  check('no page errors', errors.length === 0, JSON.stringify(errors).slice(0, 1500));

  await p.evaluate(() => window.csharpcode.app.writeFile('/workspace/backup-test.txt', 'modified'));
  const backupBytes = Array.from(readFileSync(backupPath));
  const reload = p.waitForNavigation({ timeout: 30000 });
  const restoreResult = await p.evaluate(async (bytes) => {
    const confirmations = [];
    window.confirm = (message) => (confirmations.push(message), true);
    await window.csharpcode.app.restoreBackup(new File([new Uint8Array(bytes)], 'backup.zip', { type: 'application/zip' }));
    return confirmations;
  }, backupBytes);
  await reload;
  await ready(p);
  const restoredContent = await p.evaluate(() => window.csharpcode.dotnet.call('read', '/workspace/backup-test.txt'));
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
  await typeTerm(p, 'dotnet run welcome.cs');
  let t = await waitTerm(p, /What is your name\?/, 120000);
  check('Console.ReadLine waits for typing', /What is your name\?/.test(t), t.slice(-400));
  await p.keyboard.type('Ada');
  await p.keyboard.press('Enter');
  t = await waitTerm(p, /5 squared is 25/);
  check('program output after input', /Hello, Ada!/.test(t) && /5 squared is 25/.test(t), t.slice(-400));

  // Console.ReadKey, colours and the cursor: the arrow-key menu.
  await typeTerm(p, 'dotnet run examples/menu.cs');
  await waitTerm(p, /What would you like to eat/, 60000);
  await sleep(500);
  await p.keyboard.press('ArrowDown');
  await sleep(300);
  await p.keyboard.press('Enter');
  t = await waitTerm(p, /Enjoy your[\s\S]*\$ $/, 30000);
  check('Console.ReadKey reads arrow keys', /Enjoy your/.test(t), t.slice(-400));

  // Interactive C#.
  await typeTerm(p, 'csharp');
  await waitTerm(p, /C# interactive/);
  for (const line of ['var x = 6 * 7;', 'x', 'int Sq(int n) => n * n;', 'Sq(9)', 'exit']) await typeTerm(p, line);
  t = await waitTerm(p, /> exit[\s\S]*\$ $/);
  const repl = t.split('$ csharp').pop();
  check('interactive C# keeps variables and shows values', /> x\s*\n42/.test(repl) && /> Sq\(9\)\s*\n81/.test(repl), repl);

  // Ctrl+C: a program that keeps printing stops; one that never yields restarts .NET.
  await p.evaluate(() => window.csharpcode.app.writeFile('/workspace/loop.cs', 'for (long i = 0; ; i++) if (i % 100000 == 0) Console.WriteLine(i);\n'));
  await typeTerm(p, 'dotnet run loop.cs');
  await sleep(2000);
  await p.keyboard.down('Control');
  await p.keyboard.press('c');
  await p.keyboard.up('Control');
  t = await waitTerm(p, /\^C[\s\S]*\$\s*$/, 30000);
  check('Ctrl+C stops a program that keeps printing', /\^C[\s\S]*\$\s*$/.test(t), t.slice(-300));
  await p.evaluate(() => window.csharpcode.app.writeFile('/workspace/spin.cs', 'long n = 0; while (true) n++;\n'));
  await typeTerm(p, 'dotnet run spin.cs');
  await sleep(2000);
  await p.keyboard.down('Control');
  await p.keyboard.press('c');
  await p.keyboard.up('Control');
  t = await waitTerm(p, /restarted[\s\S]*\$ $/, 60000);
  check('Ctrl+C stops a busy loop by restarting .NET', /C# was restarted/.test(t), t.slice(-300));
  await p.waitForFunction(() => window.csharpcode.app.status === 'ready', { timeout: 120000 }).catch(() => {});

  // NuGet packages (needs the network).
  await typeTerm(p, 'dotnet add package Humanizer.Core');
  t = await waitTerm(p, /Added Humanizer|error/i, 120000);
  if (/Added Humanizer/.test(t)) {
    await p.evaluate(() => window.csharpcode.app.writeFile('/workspace/hum.cs', 'using Humanizer;\nConsole.WriteLine("some_title_here".Humanize());\nConsole.WriteLine(3.ToWords());\n'));
    await typeTerm(p, 'dotnet run hum.cs');
    t = await waitTerm(p, /\$ dotnet run hum\.cs[\s\S]*\$ $/, 60000);
    check('NuGet packages work (Humanizer, with en-US culture data)', /some title here\s*\nthree/.test(t), t.slice(-600));
  } else check('dotnet add package downloads from nuget.org', false, t.slice(-400));

  // XAML practice: OpenSilver draws the open .xaml file and redraws as it changes.
  await p.evaluate(() => window.csharpcode.app.open('/workspace/examples/xaml/MainWindow.xaml'));
  const previewText = () => p.evaluate(() => document.querySelector('.preview iframe')?.contentDocument?.getElementById('opensilver-root')?.innerText ?? '');
  const waitPreview = async (re, timeout) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout && !re.test(await previewText())) await sleep(300);
    return previewText();
  };
  let xamlText = await waitPreview(/Hello, Ada!/, 120000);
  check('XAML preview draws the sample window, with a binding', /Naija Mart/.test(xamlText) && /Hello, Ada!/.test(xamlText) && /Place order/.test(xamlText), xamlText);
  // Change the file the way a script run would: the clean editor reloads it and the preview follows.
  const xamlPath = '/workspace/examples/xaml/MainWindow.xaml';
  const original = await p.evaluate((f) => window.csharpcode.dotnet.call('read', f), xamlPath);
  const rewrite = (text) => p.evaluate(async (f, t) => {
    await window.csharpcode.app.writeFile(f, t);
    window.csharpcode.app.fileChanged++;
  }, xamlPath, text);
  await rewrite(original.replace('<TextBlock Text="Customer name"', '<TextBlok Text="Customer name"'));
  await p.waitForSelector('.preview-error', { timeout: 10000 }).catch(() => {});
  const xamlError = await p.evaluate(() => document.querySelector('.preview-error')?.textContent ?? '');
  check('XAML preview reports a parse error and keeps the last good drawing', xamlError.length > 0 && /Naija Mart/.test(await previewText()), xamlError);
  await rewrite(original.replace('Place order', 'Order now'));
  await waitPreview(/Order now/, 10000);
  await p.waitForFunction(() => !document.querySelector('.preview-error'), { timeout: 10000 }).catch(() => {});
  check('XAML preview redraws and clears the error once the XAML is valid again', (await p.evaluate(() => !document.querySelector('.preview-error'))) && /Order now/.test(await previewText()));
  await p.screenshot({ path: 'test-output/xaml-preview.png' });

  // Offline: wait for the precache, then reload with the network off.
  await p.evaluate(async () => {
    const keys = await caches.keys();
    const c = await caches.open(keys.find((k) => k.startsWith('csharpcode-')));
    for (let i = 0; i < 100 && (await c.keys()).length < 20; i++) await new Promise((r) => setTimeout(r, 300));
  });
  await p.setOfflineMode(true);
  // There is now a dialog blocking us for being dirty
  p.once('dialog', async (dialog) => {
    await dialog.accept();
  });
  await p.reload();
  await ready(p).catch(() => {});
  check('works offline after the first visit', await p.evaluate(() => window.csharpcode?.app.status === 'ready'));
  await p.setOfflineMode(false);
  const dl = await fetch(url + 'csharpcode.html', { method: 'HEAD' }).catch(() => null);
  check('csharpcode.html download is published', dl?.ok === true);
  check('no page errors', errors.length === 0, JSON.stringify(errors).slice(0, 1500));
  await p.close();
  server.close();
}

await browser.close();
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
