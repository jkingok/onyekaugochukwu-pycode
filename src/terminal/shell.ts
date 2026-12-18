// csharpcode's terminal: a small shell implemented in TypeScript. C# runs in
// the browser, so there's no real operating-system shell; this one provides
// the commands a C# course needs (dotnet run, build, test, add package…),
// working on the files in /workspace.
import type { Terminal } from '@xterm/xterm';
import { dotnet } from '../dotnet/client';
import { app, ROOT, dirName } from '../state.svelte';

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
};

const HELP = `${C.bold}csharpcode terminal${C.reset}  ${C.dim}(C# runs in your browser, so these are the commands available)${C.reset}

  ${C.cyan}dotnet run${C.reset} file.cs [args]   run a program        ${C.cyan}dotnet run${C.reset}           run every .cs file in this folder
  ${C.cyan}dotnet build${C.reset} [file.cs]      check for errors     ${C.cyan}dotnet test${C.reset} [folder]  run [Fact] tests
  ${C.cyan}dotnet add package${C.reset} name     add a NuGet package  ${C.cyan}dotnet list package${C.reset}  installed packages
  ${C.cyan}dotnet new console${C.reset} [-o dir] start a program      ${C.cyan}csharp${C.reset}               interactive C#

  ${C.cyan}ls${C.reset} [-a] [path]   ${C.cyan}cd${C.reset} path   ${C.cyan}pwd${C.reset}   ${C.cyan}cat${C.reset} file   ${C.cyan}head${C.reset}/${C.cyan}tail${C.reset} [-n N] file   ${C.cyan}wc${C.reset} [-l] file
  ${C.cyan}mkdir${C.reset} [-p] dir   ${C.cyan}touch${C.reset} file   ${C.cyan}rm${C.reset} [-r] path   ${C.cyan}cp${C.reset} from to   ${C.cyan}mv${C.reset} from to
  ${C.cyan}echo${C.reset} text   ${C.cyan}grep${C.reset} [-i] text [file]   ${C.cyan}open${C.reset} file   ${C.cyan}clear${C.reset}   ${C.cyan}history${C.reset}

  Redirect output with ${C.cyan}>${C.reset} or ${C.cyan}>>${C.reset}, and pipe into head, tail, grep or wc with ${C.cyan}|${C.reset}.
  ${C.yellow}Ctrl+C${C.reset} stops a running program. ↑/↓ recall earlier commands, Tab completes file names.
`;

type Mode = 'prompt' | 'running' | 'repl';
type Pending = { kind: 'line' } | { kind: 'key' };

interface Ctx {
  out: (s: string) => void;
  err: (s: string) => void;
  stdin?: string;
}

export class Shell {
  cwd = ROOT;
  private mode: Mode = 'prompt';
  private line = '';
  private pos = 0;
  private history: string[] = [];
  private histIdx = -1;
  private pendingInput: Pending | null = null;
  /** Typed while interactive C# was busy: replayed at the next prompt, like a real terminal. */
  private typeahead = '';
  /** Between finishing a command and showing the next prompt, keys wait in typeahead too. */
  private prompting = false;
  /** After Ctrl+C, until the command ends: drop the stopped program's last output. */
  private squelch = false;
  private replPrompt = '> ';
  private replRunning = false;
  /** When set, the program's stdout is collected here (for > and |). */
  private capture: string[] | null = null;

  constructor(private term: Terminal) {
    try {
      this.history = JSON.parse(localStorage.getItem('csharpcode:history') ?? '[]');
    } catch {}
    term.onData((d) => this.onData(d));
    dotnet.on((e) => {
      if (e.event === 'stream' && e.data.target === 'term') {
        const n = e.data.text.length;
        if (this.squelch) dotnet.ack(n);
        else if (e.data.name === 'stdout' && this.capture) {
          this.capture.push(e.data.text);
          dotnet.ack(n);
        } else this.write(e.data.name === 'stderr' ? C.red + e.data.text + C.reset : e.data.text, () => dotnet.ack(n));
      } else if (e.event === 'input' && e.data.target === 'term') {
        this.onRequest(e.data.kind, e.data.arg);
      }
    });
  }

  /** Everything in the terminal's scrollback, as plain text (used by tests). */
  text() {
    const b = this.term.buffer.active;
    const out: string[] = [];
    for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? '');
    return out.join('\n').trimEnd();
  }

  start() {
    this.write(`${C.bold}${C.magenta}csharpcode${C.reset} terminal. Type ${C.cyan}help${C.reset} to see the commands.\r\n`);
    this.prompt();
  }

  /** A running program asks the terminal for something (Console.ReadLine, ReadKey, CursorLeft, WindowWidth…). */
  private onRequest(kind: 'line' | 'key' | 'cursor' | 'size', arg: string | null) {
    if (kind === 'size') return dotnet.sendReply(`${this.term.cols},${this.term.rows}`);
    if (kind === 'cursor') {
      // Wait until xterm has drawn everything written so far.
      this.term.write('', () => {
        const b = this.term.buffer.active;
        dotnet.sendReply(`${b.cursorX},${b.cursorY}`);
      });
      return;
    }
    if (kind === 'key') {
      this.pendingInput = { kind: 'key' };
      return;
    }
    this.pendingInput = { kind: 'line' };
    this.line = '';
    this.pos = 0;
    this.term.write('\x1b[s'); // remember where typed input starts
    // Keys typed before the program asked: keep the text and Enter presses.
    const typed = (arg ?? '').replace(/\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Z]/g, '').replace(/[\x00-\x0c\x0e-\x1f\x7f]/g, '');
    if (typed) this.onData(typed);
  }

  /* ---------------- output ---------------- */

  write(s: string, done?: () => void) {
    this.term.write(s.replace(/\r?\n/g, '\r\n'), done);
  }

  private promptText() {
    if (this.mode === 'repl') return this.replPrompt;
    const where = this.cwd === ROOT ? '~' : '~' + this.cwd.slice(ROOT.length);
    return `${C.green}${C.bold}csharpcode${C.reset}:${C.blue}${C.bold}${where}${C.reset}$ `;
  }

  private visibleLength(s: string) {
    return s.replace(/\x1b\[[0-9;]*m/g, '').length;
  }

  private prompt() {
    this.line = '';
    this.pos = 0;
    this.histIdx = -1;
    // Start the prompt on its own line, even if the program's output didn't end with one.
    const text = this.promptText();
    this.prompting = true;
    this.term.write('', () => {
      this.prompting = false;
      this.term.write((this.term.buffer.active.cursorX > 0 ? '\r\n' : '') + text);
      if (this.typeahead) {
        const t = this.typeahead;
        this.typeahead = '';
        this.onData(t);
      }
    });
  }

  private redraw(promptText = this.pendingInput ? '' : this.promptText()) {
    if (this.pendingInput) {
      // While a program waits for input, only redraw what the user typed.
      this.term.write('\x1b[u\x1b[K' + this.line);
    } else {
      this.term.write('\r\x1b[2K' + promptText + this.line);
    }
    const back = this.line.length - this.pos;
    if (back > 0) this.term.write(`\x1b[${back}D`);
  }

  /* ---------------- keyboard ---------------- */

  private onData(data: string) {
    if (data === '\x03') return this.ctrlC();
    if (this.pendingInput?.kind === 'key') {
      // Console.ReadKey: hand over this key press as it is.
      this.pendingInput = null;
      dotnet.sendReply(data);
      return;
    }
    if ((this.replRunning || this.prompting) && !this.pendingInput) {
      this.typeahead += data;
      return;
    }
    if (this.mode === 'running' && !this.pendingInput) {
      // Typed while a program runs: Console.KeyAvailable / ReadKey can read it.
      dotnet.pushKey(data);
      return;
    }
    if (data === '\x04') return this.ctrlD();
    if (data === '\x0c') {
      this.term.clear();
      return;
    }
    if (data.length > 1 && !data.startsWith('\x1b')) {
      // Paste: run each complete line.
      const parts = data.replace(/\r\n?/g, '\n').split('\n');
      for (let i = 0; i < parts.length; i++) {
        // Once a line starts something, the rest waits for it, as in a real terminal.
        const rest = parts.slice(i).join('\r');
        if (this.replRunning && !this.pendingInput) return void (this.typeahead += rest);
        if (this.mode === 'running' && !this.pendingInput) return void (rest && dotnet.pushKey(rest));
        this.insert(parts[i]);
        if (i < parts.length - 1) this.enter();
      }
      return;
    }
    switch (data) {
      case '\r':
        return this.enter();
      case '\x7f':
      case '\b':
        if (this.pos > 0) {
          this.line = this.line.slice(0, this.pos - 1) + this.line.slice(this.pos);
          this.pos--;
          this.redraw();
        }
        return;
      case '\x1b[3~':
        if (this.pos < this.line.length) {
          this.line = this.line.slice(0, this.pos) + this.line.slice(this.pos + 1);
          this.redraw();
        }
        return;
      case '\x1b[D':
        if (this.pos > 0) (this.pos--, this.term.write(data));
        return;
      case '\x1b[C':
        if (this.pos < this.line.length) (this.pos++, this.term.write(data));
        return;
      case '\x1b[H':
      case '\x01':
        this.pos = 0;
        return this.redraw();
      case '\x1b[F':
      case '\x05':
        this.pos = this.line.length;
        return this.redraw();
      case '\x1b[A':
        return this.historyStep(1);
      case '\x1b[B':
        return this.historyStep(-1);
      case '\t':
        return void this.complete();
    }
    if (data >= ' ' || data.length > 1) {
      if (data.startsWith('\x1b')) return;
      this.insert(data);
    }
  }

  private insert(s: string) {
    if (!s) return;
    this.line = this.line.slice(0, this.pos) + s + this.line.slice(this.pos);
    this.pos += s.length;
    if (this.pos === this.line.length && !this.pendingInput) this.term.write(s);
    else this.redraw();
  }

  private historyStep(dir: 1 | -1) {
    if (this.pendingInput || !this.history.length) return;
    this.histIdx = Math.max(-1, Math.min(this.history.length - 1, this.histIdx + dir));
    this.line = this.histIdx === -1 ? '' : this.history[this.history.length - 1 - this.histIdx];
    this.pos = this.line.length;
    this.redraw();
  }

  private async ctrlC() {
    if (this.pendingInput || this.mode === 'running' || this.replRunning) {
      this.write('\x1b[0m^C\r\n');
      this.pendingInput = null;
      // Output already on its way is dropped, so the program stops promptly on screen too.
      this.squelch = true;
      // If .NET has to be restarted, the command that was running reports it.
      await dotnet.stop();
      return;
    }
    this.write('^C\r\n');
    if (this.mode === 'repl') void dotnet.call('replCancel');
    this.replPrompt = '> ';
    this.prompt();
  }

  private ctrlD() {
    if (this.pendingInput) {
      this.pendingInput = null;
      this.write('\r\n');
      dotnet.sendReply(null);
      return;
    }
    if (this.mode === 'repl' && !this.line) {
      this.write('\r\n');
      this.leaveRepl();
      this.prompt();
    }
  }

  private enter() {
    const text = this.line;
    if (this.pendingInput) {
      this.pendingInput = null;
      this.write('\r\n');
      dotnet.sendReply(text);
      this.line = '';
      this.pos = 0;
      return;
    }
    this.write('\r\n');
    if (this.mode === 'repl') return void this.replLine(text);
    if (text.trim()) {
      if (this.history[this.history.length - 1] !== text) this.history.push(text);
      if (this.history.length > 200) this.history.shift();
      try {
        localStorage.setItem('csharpcode:history', JSON.stringify(this.history));
        app.markBackupChanged();
      } catch {}
    }
    void this.execute(text);
  }

  /* ---------------- REPL ---------------- */

  private async replLine(text: string) {
    this.replRunning = true;
    let r: string;
    try {
      r = await dotnet.call('replPush', text);
    } catch (e: any) {
      r = 'done';
      if (e?.restarted) {
        this.write(`${C.yellow}C# was restarted to stop that, so interactive C# started over (your variables were cleared).${C.reset}\r\n`);
        await dotnet.call('replStart').catch(() => {});
      }
    }
    this.replRunning = false;
    this.squelch = false;
    if (r === 'exit') {
      this.leaveRepl();
      return this.prompt();
    }
    this.replPrompt = r === 'more' ? '* ' : '> ';
    this.prompt();
  }

  private leaveRepl() {
    this.mode = 'prompt';
    this.replPrompt = '> ';
  }

  /* ---------------- running commands ---------------- */

  /** Runs a command as if typed (used by the editor's Run button). */
  async run(command: string) {
    if (this.mode !== 'prompt' || this.pendingInput) {
      app.toast('info', 'Wait for the current program to finish, or press Ctrl+C in the terminal.');
      return;
    }
    this.term.write('\r\x1b[2K' + this.promptText() + command + '\r\n');
    this.history.push(command);
    await this.execute(command);
  }

  private async execute(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return this.prompt();
    this.mode = 'running';
    try {
      for (const part of splitTop(trimmed, '&&')) {
        const code = await this.pipeline(part);
        if (code !== 0) break;
      }
    } catch (e: any) {
      if (e?.restarted) this.write(`${C.yellow}C# was restarted to stop the program (your files are safe).${C.reset}\r\n`);
      else this.write(`${C.red}${e?.message ?? e}${C.reset}\r\n`);
    }
    this.squelch = false;
    if (this.mode === 'running') this.mode = 'prompt';
    if (this.mode === 'prompt') this.prompt();
    else if (this.mode === 'repl') this.prompt();
  }

  private async pipeline(text: string): Promise<number> {
    const stages = splitTop(text, '|');
    // Output redirection on the last stage.
    let last = stages[stages.length - 1];
    let redirect: { path: string; append: boolean } | null = null;
    const m = /^(.*?)\s*(>>?)\s*(\S+)\s*$/.exec(last);
    if (m) {
      last = m[1];
      redirect = { path: this.resolve(unquote(m[3])), append: m[2] === '>>' };
      stages[stages.length - 1] = last;
    }
    let stdin: string | undefined;
    let code = 0;
    for (let i = 0; i < stages.length; i++) {
      const isLast = i === stages.length - 1;
      const collect = !isLast || !!redirect;
      const buf: string[] = [];
      const ctx: Ctx = {
        out: (s) => (collect ? buf.push(s) : this.write(s)),
        err: (s) => this.write(C.red + s + C.reset),
        stdin,
      };
      if (collect) this.capture = buf;
      try {
        code = await this.command(tokenize(stages[i]), ctx);
      } finally {
        this.capture = null;
      }
      stdin = buf.join('');
      if (code !== 0 && !isLast) break;
    }
    if (redirect) {
      let content = stdin ?? '';
      if (redirect.append && (await dotnet.call('exists', redirect.path))) content = (await dotnet.call('read', redirect.path)) + content;
      await dotnet.call('write', redirect.path, content);
      await app.refresh(dirName(redirect.path));
    }
    return code;
  }

  resolve(p: string): string {
    if (!p || p === '~') return ROOT;
    let full = p.startsWith('/') ? p : p.startsWith('~/') ? ROOT + p.slice(1) : `${this.cwd}/${p}`;
    const parts: string[] = [];
    for (const seg of full.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    }
    full = '/' + parts.join('/');
    return full;
  }

  private async readText(path: string, ctx: Ctx): Promise<string | null> {
    const full = this.resolve(path);
    if (!(await dotnet.call('exists', full))) {
      ctx.err(`${path}: No such file or directory\n`);
      return null;
    }
    if (await dotnet.call('isDir', full)) {
      ctx.err(`${path}: Is a directory\n`);
      return null;
    }
    return dotnet.call('read', full);
  }

  private async command(argv: string[], ctx: Ctx): Promise<number> {
    if (!argv.length) return 0;
    const [cmd, ...args] = argv;
    const flags = new Set(args.filter((a) => /^-[a-zA-Z]+$/.test(a)).flatMap((a) => [...a.slice(1)]));
    const plain = args.filter((a) => !/^-[a-zA-Z]+$/.test(a));
    switch (cmd) {
      case 'help':
        ctx.out(HELP);
        return 0;
      case 'clear':
      case 'cls':
        this.term.clear();
        return 0;
      case 'pwd':
        ctx.out(this.cwd + '\n');
        return 0;
      case 'cd': {
        const target = this.resolve(plain[0] ?? '~');
        if (!target.startsWith(ROOT)) {
          ctx.err(`cd: you can only use folders inside your workspace (~)\n`);
          return 1;
        }
        if (!(await dotnet.call('isDir', target))) {
          ctx.err(`cd: ${plain[0]}: No such directory\n`);
          return 1;
        }
        this.cwd = target;
        await dotnet.call('chdir', target);
        return 0;
      }
      case 'ls':
      case 'dir': {
        const targets = plain.length ? plain : ['.'];
        for (const t of targets) {
          const full = this.resolve(t);
          if (!(await dotnet.call('exists', full))) {
            ctx.err(`ls: ${t}: No such file or directory\n`);
            return 1;
          }
          if (!(await dotnet.call('isDir', full))) {
            ctx.out(t + '\n');
            continue;
          }
          const items: { name: string; dir: boolean; size: number }[] = await dotnet.call('list', full);
          const shown = items.filter((i) => flags.has('a') || !i.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name));
          if (targets.length > 1) ctx.out(`${t}:\n`);
          if (flags.has('l')) {
            for (const i of shown) ctx.out(`${i.dir ? 'd' : '-'} ${String(i.size).padStart(9)}  ${i.dir ? C.blue + C.bold + i.name + C.reset + '/' : i.name}\n`);
          } else if (shown.length) {
            ctx.out(shown.map((i) => (i.dir ? `${C.blue}${C.bold}${i.name}${C.reset}/` : i.name)).join('  ') + '\n');
          }
        }
        return 0;
      }
      case 'cat': {
        if (!plain.length && ctx.stdin !== undefined) {
          ctx.out(ctx.stdin);
          return 0;
        }
        for (const f of plain) {
          const t = await this.readText(f, ctx);
          if (t === null) return 1;
          ctx.out(t.endsWith('\n') || !t ? t : t + '\n');
        }
        return 0;
      }
      case 'head':
      case 'tail': {
        const nIdx = args.indexOf('-n');
        const n = nIdx >= 0 ? parseInt(args[nIdx + 1], 10) || 10 : /^-\d+$/.test(args[0] ?? '') ? parseInt(args[0].slice(1), 10) : 10;
        const files = args.filter((a, i) => !a.startsWith('-') && args[i - 1] !== '-n');
        const text = files.length ? await this.readText(files[0], ctx) : (ctx.stdin ?? '');
        if (text === null) return 1;
        const lines = text.split('\n');
        if (lines[lines.length - 1] === '') lines.pop();
        const pick = cmd === 'head' ? lines.slice(0, n) : lines.slice(-n);
        ctx.out(pick.join('\n') + (pick.length ? '\n' : ''));
        return 0;
      }
      case 'wc': {
        const text = plain.length ? await this.readText(plain[0], ctx) : (ctx.stdin ?? '');
        if (text === null) return 1;
        const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
        if (flags.has('l')) ctx.out(`${lines}${plain[0] ? ' ' + plain[0] : ''}\n`);
        else ctx.out(`${lines} ${text.split(/\s+/).filter(Boolean).length} ${text.length}${plain[0] ? ' ' + plain[0] : ''}\n`);
        return 0;
      }
      case 'grep': {
        const [pattern, file] = plain;
        if (!pattern) {
          ctx.err('Usage: grep [-i] text [file]\n');
          return 2;
        }
        const text = file ? await this.readText(file, ctx) : (ctx.stdin ?? '');
        if (text === null) return 1;
        const needle = flags.has('i') ? pattern.toLowerCase() : pattern;
        const hits = text.split('\n').filter((l) => (flags.has('i') ? l.toLowerCase() : l).includes(needle));
        ctx.out(hits.map((h) => h + '\n').join(''));
        return hits.length ? 0 : 1;
      }
      case 'echo':
        ctx.out(args.join(' ') + '\n');
        return 0;
      case 'mkdir':
        for (const d of plain) {
          const full = this.resolve(d);
          if ((await dotnet.call('exists', full)) && !flags.has('p')) {
            ctx.err(`mkdir: ${d}: File exists\n`);
            return 1;
          }
          await dotnet.call('mkdir', full);
          await app.refresh(dirName(full));
        }
        return 0;
      case 'touch':
        for (const f of plain) {
          const full = this.resolve(f);
          if (!(await dotnet.call('exists', full))) await dotnet.call('write', full, '');
          await app.refresh(dirName(full));
        }
        return 0;
      case 'rm':
        for (const f of plain) {
          const full = this.resolve(f);
          if (full === ROOT || !full.startsWith(ROOT + '/')) {
            ctx.err(`rm: refusing to remove ${f}\n`);
            return 1;
          }
          if (!(await dotnet.call('exists', full))) {
            if (!flags.has('f')) ctx.err(`rm: ${f}: No such file or directory\n`);
            if (!flags.has('f')) return 1;
            continue;
          }
          if ((await dotnet.call('isDir', full)) && !flags.has('r')) {
            ctx.err(`rm: ${f}: is a directory (use rm -r)\n`);
            return 1;
          }
          await dotnet.call('remove', full);
          await app.refresh(dirName(full));
        }
        return 0;
      case 'cp':
      case 'mv': {
        if (plain.length !== 2) {
          ctx.err(`Usage: ${cmd} from to\n`);
          return 2;
        }
        const from = this.resolve(plain[0]);
        let to = this.resolve(plain[1]);
        if (!(await dotnet.call('exists', from))) {
          ctx.err(`${cmd}: ${plain[0]}: No such file or directory\n`);
          return 1;
        }
        if (await dotnet.call('isDir', to)) to = `${to}/${from.slice(from.lastIndexOf('/') + 1)}`;
        if (cmd === 'mv') await dotnet.call('rename', from, to);
        else {
          if (await dotnet.call('isDir', from)) {
            ctx.err('cp: copying folders is not supported\n');
            return 1;
          }
          await dotnet.call('write', to, await dotnet.call('read', from, true));
        }
        await app.refresh(dirName(from));
        await app.refresh(dirName(to));
        return 0;
      }
      case 'open': {
        const full = this.resolve(plain[0] ?? '');
        if (!(await dotnet.call('exists', full)) || (await dotnet.call('isDir', full))) {
          ctx.err(`open: ${plain[0] ?? ''}: not a file\n`);
          return 1;
        }
        app.open(full);
        return 0;
      }
      case 'history':
        ctx.out(this.history.map((h, i) => `${String(i + 1).padStart(4)}  ${h}\n`).join(''));
        return 0;
      case 'dotnet':
        return this.dotnet(args, ctx);
      case 'csharp':
      case 'csi':
        return this.repl(ctx);
      case 'exit':
        ctx.out('This terminal stays open; close the panel to hide it.\n');
        return 0;
      default:
        if (/\.cs$/.test(cmd)) return this.dotnet(['run', cmd, ...args], ctx);
        ctx.err(`${cmd}: command not found. Type ${C.cyan}help${C.red} to see the available commands.\n`);
        return 127;
    }
  }

  private async repl(ctx: Ctx): Promise<number> {
    if (ctx.stdin !== undefined) {
      ctx.err('Piping into csharp is not supported here.\n');
      return 1;
    }
    const banner: string = await dotnet.call('replStart');
    this.write(banner + '\n');
    this.mode = 'repl';
    return 0;
  }

  private async isFile(full: string) {
    return (await dotnet.call('exists', full)) && !(await dotnet.call('isDir', full));
  }

  /** Splits `dotnet run` arguments into the thing to run and the program's own arguments. */
  private async target(cmd: string, args: string[], ctx: Ctx): Promise<{ mode: 'file' | 'project'; path: string; rest: string[] } | null> {
    let rest = [...args];
    let path: string | null = null;
    const pi = rest.findIndex((a) => a === '--project' || a === '--file');
    if (pi >= 0) {
      path = rest[pi + 1] ?? null;
      rest.splice(pi, 2);
    } else if (rest.length && rest[0] !== '--' && !rest[0].startsWith('-')) {
      path = rest.shift()!;
    }
    if (rest[0] === '--') rest = rest.slice(1);
    const full = path ? this.resolve(path) : this.cwd;
    if (!(await dotnet.call('exists', full))) {
      ctx.err(`dotnet ${cmd}: ${path}: No such file or folder\n`);
      return null;
    }
    if (await this.isFile(full)) {
      if (!/\.cs$/i.test(full)) {
        ctx.err(`dotnet ${cmd}: ${path} is not a C# file (.cs)\n`);
        return null;
      }
      return { mode: 'file', path: full, rest };
    }
    return { mode: 'project', path: full, rest };
  }

  private async dotnet(args: string[], ctx: Ctx): Promise<number> {
    const [sub, ...rest] = args;
    switch (sub) {
      case undefined:
      case '-h':
      case '--help':
      case 'help':
        ctx.out(HELP);
        return 0;
      case '--version':
        ctx.out(`${app.dotnetVersion}\n`);
        return 0;
      case '--info':
        ctx.out(`.NET ${app.dotnetVersion} (WebAssembly, in your browser)\nC# ${app.csharpVersion}\n`);
        return 0;
      case 'run': {
        const t = await this.target('run', rest, ctx);
        if (!t) return 1;
        return dotnet.call('run', t.mode, t.path, t.rest, this.cwd, 'term');
      }
      case 'build': {
        const t = await this.target('build', rest, ctx);
        if (!t) return 1;
        return dotnet.call('build', t.mode, t.path, this.cwd);
      }
      case 'test': {
        const fi = rest.indexOf('--filter');
        const filter = fi >= 0 ? (rest[fi + 1] ?? null) : null;
        const plainArgs = rest.filter((a, i) => !a.startsWith('-') && rest[i - 1] !== '--filter');
        const dir = this.resolve(plainArgs[0] ?? '.');
        if (!(await dotnet.call('isDir', dir))) {
          ctx.err(`dotnet test: ${plainArgs[0]} is not a folder\n`);
          return 1;
        }
        return dotnet.call('test', dir, filter, this.cwd);
      }
      case 'add':
      case 'remove':
      case 'list': {
        // dotnet add package X / dotnet remove package X / dotnet list package
        if (rest[0] !== 'package') {
          ctx.err(`Usage: dotnet ${sub} package${sub === 'list' ? '' : ' <name>'}\n`);
          return 1;
        }
        return dotnet.call('packages', sub, rest.slice(1));
      }
      case 'package': {
        // .NET 10 spelling: dotnet package add X / remove X / list
        const [verb, ...more] = rest;
        if (verb !== 'add' && verb !== 'remove' && verb !== 'list') {
          ctx.err('Usage: dotnet package add|remove|list [name]\n');
          return 1;
        }
        return dotnet.call('packages', verb, more);
      }
      case 'new': {
        const [template, ...opts] = rest;
        if (!template || template === 'list') {
          ctx.out('Templates:\n  console    a program (Program.cs)\n  class      a class file (dotnet new class -n Name)\n');
          return 0;
        }
        const oi = opts.findIndex((o) => o === '-o' || o === '--output');
        const ni = opts.findIndex((o) => o === '-n' || o === '--name');
        const name = ni >= 0 ? opts[ni + 1] : undefined;
        const dir = oi >= 0 ? this.resolve(opts[oi + 1]) : name && template === 'console' ? this.resolve(name) : this.cwd;
        let file: string, content: string;
        if (template === 'console') {
          file = `${dir}/Program.cs`;
          content = '// See https://aka.ms/new-console-template for more information\nConsole.WriteLine("Hello, World!");\n';
        } else if (template === 'class') {
          const cls = (name ?? 'Class1').replace(/[^A-Za-z0-9_]/g, '') || 'Class1';
          file = `${dir}/${cls}.cs`;
          content = `public class ${cls}\n{\n}\n`;
        } else {
          ctx.err(`dotnet new: no template called "${template}". Try: dotnet new console\n`);
          return 1;
        }
        if (await dotnet.call('exists', file)) {
          ctx.err(`dotnet new: ${relFrom(this.cwd, file)} already exists\n`);
          return 1;
        }
        await dotnet.call('write', file, content);
        await app.refresh(dirName(file));
        ctx.out(`Created ${relFrom(this.cwd, file)}\n`);
        return 0;
      }
      case 'repl':
        return this.repl(ctx);
      default:
        if (/\.cs$/i.test(sub)) return this.dotnet(['run', sub, ...rest], ctx);
        ctx.err(`dotnet ${sub}: not available here. Type ${C.cyan}dotnet help${C.red} to see the commands.\n`);
        return 1;
    }
  }

  /* ---------------- Tab completion ---------------- */

  private async complete() {
    if (this.pendingInput || this.mode === 'repl') return;
    const before = this.line.slice(0, this.pos);
    const m = /(\S*)$/.exec(before)!;
    const word = m[1];
    const isFirst = !before.slice(0, before.length - word.length).trim();
    const slash = word.lastIndexOf('/');
    const dirPart = slash >= 0 ? word.slice(0, slash + 1) : '';
    const stem = word.slice(slash + 1);
    let options: string[] = [];
    if (isFirst && !dirPart) {
      options = ['dotnet', 'csharp', 'ls', 'cd', 'pwd', 'cat', 'head', 'tail', 'mkdir', 'touch', 'rm', 'cp', 'mv', 'echo', 'grep', 'wc', 'open', 'clear', 'history', 'help'].filter((c) => c.startsWith(stem));
    } else {
      const dir = this.resolve(dirPart || '.');
      try {
        const items: { name: string; dir: boolean }[] = await dotnet.call('list', dir);
        options = items.filter((i) => i.name.startsWith(stem)).map((i) => i.name + (i.dir ? '/' : ''));
      } catch {}
    }
    if (!options.length) return;
    if (options.length === 1) {
      const add = options[0].slice(stem.length) + (options[0].endsWith('/') || isFirst ? (isFirst ? ' ' : '') : ' ');
      this.insert(add);
      return;
    }
    let common = options[0];
    for (const o of options) while (!o.startsWith(common)) common = common.slice(0, -1);
    if (common.length > stem.length) return this.insert(common.slice(stem.length));
    this.write('\r\n' + options.join('  ') + '\r\n');
    this.redraw();
  }
}

function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === q) q = null;
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (s.startsWith(sep, i) && (sep !== '|' || s[i + 1] !== '|')) {
      out.push(cur.trim());
      cur = '';
      i += sep.length - 1;
    } else cur += ch;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

function tokenize(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  let has = false;
  for (const ch of s) {
    if (q) {
      if (ch === q) q = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

const unquote = (s: string) => s.replace(/^(['"])(.*)\1$/, '$2');

const relFrom = (cwd: string, p: string) => (p.startsWith(cwd + '/') ? p.slice(cwd.length + 1) : p);
