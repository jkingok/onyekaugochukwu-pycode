// `git` for the pycode terminal, built on isomorphic-git (a Git written in
// JavaScript). Everything stays in the browser: "remotes" are bare
// repositories in the same file system (by default under ~/.remotes), and
// push / fetch / pull / clone copy objects between folders instead of
// talking to a server. Nothing is sent over the network.
//
// The module only needs a promise-based fs (Node's fs.promises shape), so it
// runs in the Python worker on Pyodide's file system, and in Node for tests.
import * as git from 'isomorphic-git';

export interface GitFs {
  readFile(path: string, opts?: any): Promise<any>;
  writeFile(path: string, data: any, opts?: any): Promise<void>;
  unlink(path: string): Promise<void>;
  readdir(path: string): Promise<string[]>;
  mkdir(path: string, opts?: any): Promise<void>;
  rmdir(path: string): Promise<void>;
  stat(path: string): Promise<any>;
  lstat(path: string): Promise<any>;
  readlink?(path: string): Promise<any>;
  symlink?(target: string, path: string): Promise<void>;
  chmod?(path: string, mode: number): Promise<void>;
}

export interface GitResult {
  code: number;
  /** Output chunks in order: [isError, text]. */
  out: [boolean, string][];
  /** True when files in the working tree may have changed. */
  changed: boolean;
}

export const HOME = '/workspace';
export const REMOTES = `${HOME}/.remotes`;
const GLOBAL_CONFIG = `${HOME}/.gitconfig`;
const CONFLICTS = 'PYCODE_CONFLICTS';

const C = { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m' };

class Exit extends Error {
  constructor(public code: number) {
    super('exit');
  }
}

/* ---------------- paths ---------------- */

export function normalize(p: string): string {
  const parts: string[] = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return '/' + parts.join('/');
}
const join = (...p: string[]) => normalize(p.join('/'));
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const parent = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/';
const short = (oid: string) => oid.slice(0, 7);
const tilde = (p: string) => (p === HOME ? '~' : p.startsWith(HOME + '/') ? '~' + p.slice(HOME.length) : p);

/* ---------------- the command ---------------- */

export async function runGit(fs: GitFs, cwd: string, args: string[]): Promise<GitResult> {
  const res: GitResult = { code: 0, out: [], changed: false };
  // `git -C <dir> ...` runs as if started in <dir>.
  while (args[0] === '-C' && args[1]) {
    const d = args[1];
    cwd = d === '~' ? HOME : d.startsWith('~/') ? join(HOME, d.slice(2)) : d.startsWith('/') ? normalize(d) : join(cwd, d);
    args = args.slice(2);
  }
  const g = new Git(fs, cwd, res);
  try {
    res.code = await g.main(args);
  } catch (e: any) {
    if (e instanceof Exit) res.code = e.code;
    else {
      res.out.push([true, `fatal: ${e?.message ?? e}\n`]);
      res.code = 128;
    }
  }
  return res;
}

const USAGE = `usage: git <command> [<args>]

Everything happens in your browser. A "remote" is a bare repository in a
folder (make one with ${C.cyan}git init --bare ~/.remotes/NAME.git${C.reset}), so it works offline
and nothing leaves your computer.

start a working area
   ${C.cyan}init${C.reset} [--bare] [dir]      create a repository
   ${C.cyan}clone${C.reset} <remote> [dir]     copy a repository into a new folder

work on the current change
   ${C.cyan}add${C.reset} <path>...  ${C.cyan}rm${C.reset} [--cached] <path>...  ${C.cyan}restore${C.reset} [--staged] <path>...
   ${C.cyan}reset${C.reset} [--soft|--hard] [commit]

examine the history and state
   ${C.cyan}status${C.reset}  ${C.cyan}diff${C.reset} [--staged] [path]  ${C.cyan}log${C.reset} [--oneline] [--all] [-n N]  ${C.cyan}show${C.reset} [commit]

grow, mark and tweak your history
   ${C.cyan}commit${C.reset} [-a] -m "message"   ${C.cyan}branch${C.reset} [-d] [name]   ${C.cyan}switch${C.reset} [-c] <branch>
   ${C.cyan}checkout${C.reset} [-b] <branch>      ${C.cyan}merge${C.reset} <branch> | --abort   ${C.cyan}tag${C.reset} [name]

collaborate
   ${C.cyan}remote${C.reset} [-v] | add <name> <path> | remove <name>
   ${C.cyan}fetch${C.reset} [remote]  ${C.cyan}pull${C.reset} [remote [branch]]  ${C.cyan}push${C.reset} [-u] [remote [branch]]

setup
   ${C.cyan}config${C.reset} [--global] user.name "Your Name"   ${C.cyan}config${C.reset} [--global] user.email you@example.com
`;

class Git {
  dir = '';
  gitdir = '';
  cache = {};

  constructor(
    private fs: GitFs,
    private cwd: string,
    private res: GitResult,
  ) {}

  out(s: string) {
    this.res.out.push([false, s]);
  }
  err(s: string) {
    this.res.out.push([true, s]);
  }
  fatal(s: string, code = 128): never {
    this.err(`fatal: ${s}\n`);
    throw new Exit(code);
  }
  usage(s: string): never {
    this.err(`usage: ${s}\n`);
    throw new Exit(129);
  }

  get opts() {
    return { fs: this.fs, dir: this.dir, gitdir: this.gitdir, cache: this.cache };
  }

  /* ---------- fs helpers ---------- */

  async exists(p: string) {
    try {
      await this.fs.stat(p);
      return true;
    } catch {
      return false;
    }
  }
  async isDir(p: string) {
    try {
      const st = await this.fs.stat(p);
      return st.isDirectory();
    } catch {
      return false;
    }
  }
  async mkdirp(p: string) {
    if (p === '/' || (await this.isDir(p))) return;
    await this.mkdirp(parent(p));
    await this.fs.mkdir(p);
  }
  async readText(p: string): Promise<string | null> {
    try {
      return await this.fs.readFile(p, { encoding: 'utf8' });
    } catch {
      return null;
    }
  }
  async remove(p: string) {
    try {
      await this.fs.unlink(p);
    } catch {}
  }

  /** Copies every object file that `to` lacks. Git objects never change, so this is safe. */
  async copyObjects(from: string, to: string) {
    let n = 0;
    const walk = async (rel: string) => {
      const src = join(from, 'objects', rel);
      for (const name of await this.fs.readdir(src)) {
        const s = join(src, name);
        const d = join(to, 'objects', rel, name);
        if (await this.isDir(s)) await walk(rel ? `${rel}/${name}` : name);
        else if (!(await this.exists(d))) {
          await this.mkdirp(parent(d));
          await this.fs.writeFile(d, await this.fs.readFile(s));
          n++;
        }
      }
    };
    await walk('');
    return n;
  }

  /* ---------- repository discovery ---------- */

  resolve(p: string) {
    if (p === '~') return HOME;
    if (p.startsWith('~/')) return join(HOME, p.slice(2));
    return p.startsWith('/') ? normalize(p) : join(this.cwd, p);
  }

  async isBare(p: string) {
    return (await this.exists(join(p, 'HEAD'))) && (await this.isDir(join(p, 'objects'))) && (await this.isDir(join(p, 'refs')));
  }

  async findRepo(): Promise<boolean> {
    let d = this.cwd;
    while (true) {
      if (await this.isDir(join(d, '.git'))) {
        this.dir = d;
        this.gitdir = join(d, '.git');
        return true;
      }
      if (d === '/') return false;
      d = parent(d);
    }
  }

  async needRepo() {
    if (!(await this.findRepo())) {
      if (await this.isBare(this.cwd)) this.fatal('this operation must be run in a work tree');
      this.fatal('not a git repository (or any of the parent directories): .git\nhint: run "git init" to make this folder a repository.');
    }
  }

  /** Repository-relative path for a user path, or fails if it's outside the repository. */
  rel(p: string): string {
    const full = this.resolve(p);
    if (full === this.dir) return '.';
    if (!full.startsWith(this.dir === '/' ? '/' : this.dir + '/')) this.fatal(`${p}: '${tilde(full)}' is outside repository at '${tilde(this.dir)}'`);
    return full.slice(this.dir.length + 1);
  }

  async branch() {
    return (await git.currentBranch({ ...this.opts, fullname: false })) as string | undefined;
  }
  async head(): Promise<string | null> {
    try {
      return await git.resolveRef({ ...this.opts, ref: 'HEAD' });
    } catch {
      return null;
    }
  }
  async oidOf(ref: string): Promise<string> {
    const m = /^(.*?)((?:[~^]\d*)*)$/.exec(ref)!;
    let oid: string;
    try {
      oid = m[1] === '' || m[1] === '@' ? await git.resolveRef({ ...this.opts, ref: 'HEAD' }) : await git.expandOid({ ...this.opts, oid: m[1] }).catch(() => git.resolveRef({ ...this.opts, ref: m[1] }));
    } catch {
      this.fatal(`ambiguous argument '${ref}': unknown revision or path not in the working tree.`);
    }
    for (const step of m[2].match(/[~^]\d*/g) ?? []) {
      const count = step.length > 1 ? parseInt(step.slice(1), 10) : 1;
      for (let i = 0; i < (step[0] === '~' ? count : 1); i++) {
        const { commit } = await git.readCommit({ ...this.opts, oid });
        const idx = step[0] === '^' ? count - 1 : 0;
        if (!commit.parent[idx]) this.fatal(`ambiguous argument '${ref}': unknown revision or path not in the working tree.`);
        oid = commit.parent[idx];
      }
    }
    return oid;
  }

  async author() {
    const local = async (k: string) => (await git.getConfig({ ...this.opts, path: k })) as string | undefined;
    const glob = await readIni(this.fs, GLOBAL_CONFIG);
    const name = (await local('user.name')) ?? glob['user.name'];
    const email = (await local('user.email')) ?? glob['user.email'];
    if (!name || !email) {
      this.err(`Author identity unknown

*** Please tell me who you are.

Run

  git config --global user.email "you@example.com"
  git config --global user.name "Your Name"

to set your account's default identity.
`);
      this.fatal('unable to auto-detect email address');
    }
    return { name, email };
  }

  async writeExclude(gitdir: string) {
    const f = join(gitdir, 'info', 'exclude');
    await this.mkdirp(parent(f));
    const cur = (await this.readText(f)) ?? '';
    if (!cur.includes('.remotes/')) await this.fs.writeFile(f, cur + '# pycode: keep practice remotes and your global settings out of repositories\n.remotes/\n.gitconfig\n', 'utf8');
  }

  /* ---------- status ---------- */

  async matrix(filepaths?: string[]) {
    const nested = await this.nestedRepos();
    const rows = await git.statusMatrix({ ...this.opts, filepaths });
    // Like Git, leave other repositories inside this one (e.g. a clone in a subfolder) alone.
    return nested.length ? rows.filter(([f]) => !nested.some((n) => f.startsWith(n + '/'))) : rows;
  }

  private nested: string[] | null = null;
  /** Folders inside the working tree that are repositories of their own (repository-relative). */
  async nestedRepos(): Promise<string[]> {
    if (this.nested) return this.nested;
    const out: string[] = [];
    const walk = async (rel: string) => {
      let names: string[] = [];
      try {
        names = await this.fs.readdir(join(this.dir, rel));
      } catch {}
      for (const n of names) {
        if (n === '.git') continue;
        const r = rel ? `${rel}/${n}` : n;
        if (!(await this.isDir(join(this.dir, r)))) continue;
        if ((await this.exists(join(this.dir, r, '.git'))) || (await this.isBare(join(this.dir, r)))) out.push(r);
        else await walk(r);
      }
    };
    await walk('');
    return (this.nested = out);
  }

  async conflicts(): Promise<string[]> {
    const t = await this.readText(join(this.gitdir, CONFLICTS));
    return t ? t.split('\n').filter(Boolean) : [];
  }

  /** Tracked files with changes that aren't committed. */
  async dirty(): Promise<string[]> {
    return (await this.matrix()).filter(([, h, w, s]) => !(h === 0 && s === 0) && !(h === 1 && w === 1 && s === 1)).map(([f]) => f);
  }

  /* ---------- dispatch ---------- */

  async main(args: string[]): Promise<number> {
    const [cmd, ...rest] = args;
    switch (cmd) {
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        this.out(USAGE);
        return cmd ? 0 : 1;
      case '--version':
      case 'version':
        this.out(`git version 2 (isomorphic-git ${git.version()}, running in your browser)\n`);
        return 0;
      case 'init':
        return this.init(rest);
      case 'clone':
        return this.clone(rest);
      case 'config':
        return this.config(rest);
    }
    await this.needRepo();
    switch (cmd) {
      case 'status':
        return this.status(rest);
      case 'add':
        return this.add(rest);
      case 'rm':
        return this.rm(rest);
      case 'restore':
        return this.restore(rest);
      case 'reset':
        return this.reset(rest);
      case 'commit':
        return this.commit(rest);
      case 'log':
        return this.log(rest);
      case 'show':
        return this.show(rest);
      case 'diff':
        return this.diff(rest);
      case 'branch':
        return this.branchCmd(rest);
      case 'checkout':
        return this.checkout(rest);
      case 'switch':
        return this.switchCmd(rest);
      case 'merge':
        return this.merge(rest);
      case 'tag':
        return this.tag(rest);
      case 'remote':
        return this.remote(rest);
      case 'fetch':
        return this.fetch(rest);
      case 'pull':
        return this.pull(rest);
      case 'push':
        return this.push(rest);
      default:
        this.err(`git: '${cmd}' is not a git command here. See 'git help'.\n`);
        return 1;
    }
  }

  /* ---------- init / clone / config ---------- */

  async init(args: string[]) {
    const bare = args.includes('--bare');
    const bIdx = args.findIndex((a) => a === '-b' || a === '--initial-branch');
    const defaultBranch = bIdx >= 0 ? args[bIdx + 1] : 'main';
    const pos = args.filter((a, i) => !a.startsWith('-') && (bIdx < 0 || i !== bIdx + 1));
    const dir = this.resolve(pos[0] ?? '.');
    if (!dir.startsWith(HOME)) this.fatal('repositories must be inside your workspace (~)');
    await this.mkdirp(dir);
    const gitdir = bare ? dir : join(dir, '.git');
    const existed = await this.exists(join(gitdir, 'HEAD'));
    await git.init({ fs: this.fs, dir, gitdir, bare, defaultBranch });
    if (!bare) await this.writeExclude(gitdir);
    this.out(`${existed ? 'Reinitialized existing' : 'Initialized empty'} Git repository in ${tilde(gitdir)}/\n`);
    this.res.changed = true;
    return 0;
  }

  async remotePath(url: string, from: string): Promise<string> {
    const p = url.startsWith('/') || url.startsWith('~') ? this.resolve(url) : join(from, url);
    if (/^[a-z]+:\/\//i.test(url) || /^git@/.test(url)) {
      this.fatal(`'${url}': this practice Git works offline, so remotes are folders in your browser.\nhint: make one with: git init --bare ~/.remotes/NAME.git`);
    }
    return p;
  }

  async clone(args: string[]) {
    const pos = args.filter((a) => !a.startsWith('-'));
    if (!pos[0]) this.usage('git clone <repository> [<directory>]');
    const src = await this.remotePath(pos[0], this.cwd);
    if (!(await this.isBare(src)) && !(await this.isDir(join(src, '.git')))) this.fatal(`repository '${pos[0]}' does not exist`);
    const srcGit = (await this.isBare(src)) ? src : join(src, '.git');
    const dir = this.resolve(pos[1] ?? base(src).replace(/\.git$/, ''));
    if (!dir.startsWith(HOME + '/')) this.fatal('the new folder must be inside your workspace (~)');
    if ((await this.exists(dir)) && (await this.fs.readdir(dir)).length) this.fatal(`destination path '${pos[1] ?? base(dir)}' already exists and is not an empty directory.`);
    this.out(`Cloning into '${pos[1] ?? base(dir)}'...\n`);
    await this.mkdirp(dir);
    this.dir = dir;
    this.gitdir = join(dir, '.git');
    // The remote's default branch.
    let headBranch = 'main';
    const headRef = await this.readText(join(srcGit, 'HEAD'));
    const m = /ref: refs\/heads\/(.+)/.exec(headRef ?? '');
    if (m) headBranch = m[1].trim();
    await git.init({ ...this.opts, defaultBranch: headBranch });
    await this.writeExclude(this.gitdir);
    await git.addRemote({ ...this.opts, remote: 'origin', url: src });
    const branches = await this.fetchFrom('origin', src, true);
    if (!branches.length) {
      this.err('warning: You appear to have cloned an empty repository.\n');
      this.res.changed = true;
      return 0;
    }
    if (!branches.includes(headBranch)) headBranch = branches[0];
    const oid = await git.resolveRef({ ...this.opts, ref: `refs/remotes/origin/${headBranch}` });
    await git.writeRef({ ...this.opts, ref: `refs/heads/${headBranch}`, value: oid, force: true });
    await git.writeRef({ ...this.opts, ref: 'HEAD', value: `refs/heads/${headBranch}`, symbolic: true, force: true });
    await this.setUpstream(headBranch, 'origin', headBranch);
    await git.checkout({ ...this.opts, ref: headBranch, force: true });
    this.out('done.\n');
    this.res.changed = true;
    return 0;
  }

  async config(args: string[]) {
    const global = args.includes('--global');
    const list = args.includes('--list') || args.includes('-l');
    const pos = args.filter((a) => !a.startsWith('--') && a !== '-l');
    const inRepo = await this.findRepo();
    if (!global && !inRepo && !list) this.fatal('not in a git directory\nhint: use --global to set it for every repository.');
    if (list) {
      const glob = await readIni(this.fs, GLOBAL_CONFIG);
      for (const [k, v] of Object.entries(glob)) this.out(`${k}=${v}\n`);
      if (inRepo && !global) {
        const t = (await this.readText(join(this.gitdir, 'config'))) ?? '';
        for (const [k, v] of Object.entries(parseIni(t))) this.out(`${k}=${v}\n`);
      }
      return 0;
    }
    const [key, value] = pos;
    if (!key) this.usage('git config [--global] <name> [<value>]');
    if (!/^[a-z][\w-]*(\.[^.\s]+)?\.[a-z][\w-]*$/i.test(key)) this.err(`error: key does not contain a section: ${key}\n`);
    if (value === undefined) {
      const v = global ? (await readIni(this.fs, GLOBAL_CONFIG))[key] : ((await git.getConfig({ ...this.opts, path: key })) ?? (await readIni(this.fs, GLOBAL_CONFIG))[key]);
      if (v === undefined) return 1;
      this.out(`${v}\n`);
      return 0;
    }
    if (global) {
      const cur = await readIni(this.fs, GLOBAL_CONFIG);
      cur[key] = value;
      await this.fs.writeFile(GLOBAL_CONFIG, writeIni(cur), 'utf8');
    } else await git.setConfig({ ...this.opts, path: key, value });
    return 0;
  }

  /* ---------- status / add / rm / restore / reset ---------- */

  async status(args: string[]) {
    const shortFmt = args.includes('-s') || args.includes('--short');
    const br = await this.branch();
    const head = await this.head();
    const conflicts = await this.conflicts();
    const rows = await this.matrix();
    const staged: [string, string][] = [];
    const unstaged: [string, string][] = [];
    const untracked: string[] = [];
    for (const [f, h, w, s] of rows) {
      if (conflicts.includes(f)) continue;
      if (h === 0 && s !== 0) staged.push(['new file', f]);
      else if (h === 1 && s === 0) staged.push(['deleted', f]);
      else if (h === 1 && (s === 2 || s === 3)) staged.push(['modified', f]);
      if (s === 0) {
        if (w !== 0) untracked.push(f);
      } else if (w === 0) unstaged.push(['deleted', f]);
      else if (s === 3 || (s === 1 && w === 2)) unstaged.push(['modified', f]);
    }
    if (shortFmt) {
      const code = (f: string) => {
        const st = staged.find((x) => x[1] === f)?.[0];
        const un = unstaged.find((x) => x[1] === f)?.[0];
        const l = (k?: string) => (k === 'new file' ? 'A' : k === 'deleted' ? 'D' : k === 'modified' ? 'M' : ' ');
        return `${C.green}${l(st)}${C.red}${l(un)}${C.reset}`;
      };
      const files = [...new Set([...staged.map((x) => x[1]), ...unstaged.map((x) => x[1])])].sort();
      for (const f of conflicts) this.out(`${C.red}UU${C.reset} ${f}\n`);
      for (const f of files) this.out(`${code(f)} ${f}\n`);
      for (const f of untracked) this.out(`${C.red}??${C.reset} ${f}\n`);
      return 0;
    }
    this.out(br ? `On branch ${br}\n` : `${C.red}HEAD detached at ${short(head ?? '')}${C.reset}\n`);
    if (br) await this.trackingInfo(br);
    if (!head) this.out('\nNo commits yet\n');
    if (conflicts.length) {
      this.out(`You have unmerged paths.\n  (fix conflicts and run "git commit")\n  (use "git merge --abort" to abort the merge)\n\nUnmerged paths:\n  (use "git add <file>..." to mark resolution)\n`);
      for (const f of conflicts) this.out(`\t${C.red}both modified:   ${f}${C.reset}\n`);
    } else if (await this.exists(join(this.gitdir, 'MERGE_HEAD'))) {
      this.out('\nAll conflicts fixed but you are still merging.\n  (use "git commit" to conclude merge)\n');
    }
    const list = (title: string, hint: string, items: [string, string][], color: string) => {
      if (!items.length) return;
      this.out(`\n${title}:\n${hint}`);
      for (const [k, f] of items) this.out(`\t${color}${(k + ':').padEnd(12)}${f}${C.reset}\n`);
    };
    list('Changes to be committed', `  (use "git restore --staged <file>..." to unstage)\n`, staged, C.green);
    list('Changes not staged for commit', `  (use "git add <file>..." to update what will be committed)\n  (use "git restore <file>..." to discard changes in working directory)\n`, unstaged, C.red);
    if (untracked.length) {
      this.out(`\nUntracked files:\n  (use "git add <file>..." to include in what will be committed)\n`);
      // Like Git, show an untracked folder once rather than every file in it.
      const tracked = new Set(rows.filter((r) => r[1] || r[3]).map((r) => r[0]));
      const shown = new Set<string>();
      for (const f of untracked) {
        const parts = f.split('/');
        let pick = f;
        for (let i = 1; i < parts.length; i++) {
          const d = parts.slice(0, i).join('/');
          if (![...tracked].some((t) => t.startsWith(d + '/'))) {
            pick = d + '/';
            break;
          }
        }
        shown.add(pick);
      }
      for (const f of shown) this.out(`\t${C.red}${f}${C.reset}\n`);
    }
    if (!staged.length && !conflicts.length) {
      if (unstaged.length) this.out('\nno changes added to commit (use "git add" and/or "git commit -a")\n');
      else if (untracked.length) this.out('\nnothing added to commit but untracked files present (use "git add" to track)\n');
      else this.out(head ? '\nnothing to commit, working tree clean\n' : '\nnothing to commit (create/copy files and use "git add" to track)\n');
    }
    return 0;
  }

  async trackingInfo(br: string) {
    const up = await this.upstream(br);
    if (!up) return;
    const local = await this.head();
    let remote: string;
    try {
      remote = await git.resolveRef({ ...this.opts, ref: `refs/remotes/${up.remote}/${up.branch}` });
    } catch {
      this.out(`Your branch is based on '${up.remote}/${up.branch}', but the upstream is gone.\n`);
      return;
    }
    if (!local) return;
    const [ahead, behind] = await this.aheadBehind(local, remote);
    const name = `'${up.remote}/${up.branch}'`;
    if (!ahead && !behind) this.out(`Your branch is up to date with ${name}.\n`);
    else if (ahead && !behind) this.out(`Your branch is ahead of ${name} by ${ahead} commit${ahead > 1 ? 's' : ''}.\n  (use "git push" to publish your local commits)\n`);
    else if (behind && !ahead) this.out(`Your branch is behind ${name} by ${behind} commit${behind > 1 ? 's' : ''}, and can be fast-forwarded.\n  (use "git pull" to update your local branch)\n`);
    else this.out(`Your branch and ${name} have diverged,\nand have ${ahead} and ${behind} different commits each, respectively.\n  (use "git pull" if you want to integrate the remote branch with yours)\n`);
  }

  async reachable(oid: string): Promise<Set<string>> {
    const seen = new Set<string>();
    const stack = [oid];
    while (stack.length) {
      const o = stack.pop()!;
      if (seen.has(o)) continue;
      seen.add(o);
      try {
        const { commit } = await git.readCommit({ ...this.opts, oid: o });
        stack.push(...commit.parent);
      } catch {}
    }
    return seen;
  }
  async aheadBehind(a: string, b: string) {
    const ra = await this.reachable(a);
    const rb = await this.reachable(b);
    return [[...ra].filter((x) => !rb.has(x)).length, [...rb].filter((x) => !ra.has(x)).length];
  }

  async paths(args: string[], cmd: string) {
    const pos = args.filter((a) => !a.startsWith('-') || a === '-');
    if (!pos.length) {
      this.err(`Nothing specified, nothing ${cmd === 'add' ? 'added' : 'done'}.\nhint: Maybe you wanted to say 'git ${cmd} .'?\n`);
      throw new Exit(0);
    }
    return pos.map((p) => this.rel(p));
  }

  /** Rows of the status matrix under the given repository-relative paths ('.' means everything). */
  async rowsFor(paths: string[], allowEmpty = false) {
    const rows = await this.matrix();
    const pick = rows.filter(([f]) => paths.some((p) => p === '.' || f === p || f.startsWith(p + '/')));
    for (const p of paths) {
      if (!allowEmpty && p !== '.' && !rows.some(([f]) => f === p || f.startsWith(p + '/'))) this.fatal(`pathspec '${p}' did not match any files`);
    }
    return pick;
  }

  async add(args: string[]) {
    const all = args.includes('-A') || args.includes('--all');
    const paths = all && !args.some((a) => !a.startsWith('-')) ? ['.'] : await this.paths(args, 'add');
    const rows = await this.rowsFor(paths);
    const conflicts = await this.conflicts();
    for (const [f, , w] of rows) {
      if (w === 0) await git.remove({ ...this.opts, filepath: f });
      else await git.add({ ...this.opts, filepath: f });
    }
    const left = conflicts.filter((c) => !rows.some(([f]) => f === c));
    if (left.length !== conflicts.length) await this.fs.writeFile(join(this.gitdir, CONFLICTS), left.join('\n'), 'utf8');
    return 0;
  }

  async rm(args: string[]) {
    const cached = args.includes('--cached');
    const recursive = args.includes('-r');
    const paths = await this.paths(args.filter((a) => a !== '--cached' && a !== '-r' && a !== '-f'), 'rm');
    const rows = (await this.rowsFor(paths)).filter(([, h, , s]) => h || s);
    for (const p of paths) if (p !== '.' && !recursive && rows.some(([f]) => f.startsWith(p + '/'))) this.fatal(`not removing '${p}' recursively without -r`);
    for (const [f] of rows) {
      await git.remove({ ...this.opts, filepath: f });
      if (!cached) await this.remove(join(this.dir, f));
      this.out(`rm '${f}'\n`);
    }
    this.res.changed = !cached;
    return 0;
  }

  async restore(args: string[]) {
    const staged = args.includes('--staged') || args.includes('-S');
    const paths = await this.paths(args.filter((a) => a !== '--staged' && a !== '-S' && a !== '--worktree' && a !== '-W'), 'restore');
    const rows = await this.rowsFor(paths);
    for (const [f, h, , s] of rows) {
      if (staged) {
        if (h) await git.resetIndex({ ...this.opts, filepath: f });
        else if (s) await git.remove({ ...this.opts, filepath: f });
      } else if (s) {
        // Put the staged version back in the working tree.
        const oid = await this.indexOid(f);
        if (oid) {
          const { blob } = await git.readBlob({ ...this.opts, oid });
          await this.mkdirp(parent(join(this.dir, f)));
          await this.fs.writeFile(join(this.dir, f), blob);
          this.res.changed = true;
        }
      }
    }
    return 0;
  }

  async indexOid(filepath: string): Promise<string | null> {
    let found: string | null = null;
    await git.walk({
      ...this.opts,
      trees: [git.STAGE()],
      map: async (f, [e]) => {
        if (f !== '.' && !filepath.startsWith(f) && f !== filepath) return null;
        if (f === filepath && e) found = await e.oid();
        return true;
      },
    });
    return found;
  }

  async reset(args: string[]) {
    const mode = args.includes('--hard') ? 'hard' : args.includes('--soft') ? 'soft' : 'mixed';
    const pos = args.filter((a) => !a.startsWith('--'));
    const br = await this.branch();
    // `git reset <file>` unstages, like `git restore --staged`.
    if (pos.length && mode === 'mixed') {
      const isRev = await this.oidOf(pos[0]).then(
        () => true,
        () => false,
      );
      if (!isRev || pos.length > 1) return this.restore(['--staged', ...(isRev ? pos.slice(1) : pos)]);
    }
    const target = pos[0] ? await this.oidOf(pos[0]) : await this.head();
    if (!target) this.fatal('ambiguous argument HEAD: no commits yet');
    if (br) await git.writeRef({ ...this.opts, ref: `refs/heads/${br}`, value: target, force: true });
    else await git.writeRef({ ...this.opts, ref: 'HEAD', value: target, force: true });
    if (mode === 'hard') {
      await git.checkout({ ...this.opts, ref: br ?? target, force: true });
      await this.clearMerge();
      const { commit } = await git.readCommit({ ...this.opts, oid: target });
      this.out(`HEAD is now at ${short(target)} ${commit.message.split('\n')[0]}\n`);
      this.res.changed = true;
    } else if (mode === 'mixed') {
      for (const [f] of await this.matrix()) await git.resetIndex({ ...this.opts, filepath: f }).catch(() => {});
      const changed = await this.dirty();
      if (changed.length) this.out('Unstaged changes after reset:\n' + changed.map((f) => `M\t${f}\n`).join(''));
    }
    return 0;
  }

  /* ---------- commit / log / show ---------- */

  async commit(args: string[]) {
    let message: string | undefined;
    const msgs: string[] = [];
    let all = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-m' || a === '--message') msgs.push(args[++i] ?? '');
      else if (a.startsWith('--message=')) msgs.push(a.slice(10));
      else if (a === '-a' || a === '--all') all = true;
      else if (a === '-am') {
        all = true;
        msgs.push(args[++i] ?? '');
      }
    }
    if (msgs.length) message = msgs.join('\n\n');
    const mergeHead = (await this.readText(join(this.gitdir, 'MERGE_HEAD')))?.trim();
    if (await this.conflicts().then((c) => c.length)) {
      this.err('error: Committing is not possible because you have unmerged files.\nhint: Fix them up in the work tree, and then use \'git add <file>\'\nhint: as appropriate to mark resolution and make a commit.\n');
      this.fatal('Exiting because of an unresolved conflict.');
    }
    if (message === undefined && mergeHead) message = (await this.readText(join(this.gitdir, 'MERGE_MSG')))?.trim() || 'Merge';
    if (message === undefined) {
      this.err('error: there is no text editor in this terminal, so write the message with -m:\n    git commit -m "Describe your change"\n');
      return 1;
    }
    if (!message.trim()) {
      this.err('Aborting commit due to empty commit message.\n');
      return 1;
    }
    const author = await this.author();
    if (all) for (const [f, h, w, s] of await this.matrix()) if (h || s) w === 0 ? await git.remove({ ...this.opts, filepath: f }) : await git.add({ ...this.opts, filepath: f });
    const rows = await this.matrix();
    const changes = rows.filter(([, h, , s]) => (h === 0 && s !== 0) || (h === 1 && s !== 1));
    const head = await this.head();
    if (!changes.length && !mergeHead) {
      const br = await this.branch();
      this.out(`On branch ${br}\n`);
      const untracked = rows.some(([, h, w, s]) => !h && !s && w);
      const unstaged = rows.some(([, h, w, s]) => (h || s) && !(h === 1 && w === 1 && s === 1));
      this.out(unstaged ? 'no changes added to commit (use "git add" and/or "git commit -a")\n' : untracked ? 'nothing added to commit but untracked files present (use "git add" to track)\n' : 'nothing to commit, working tree clean\n');
      return 1;
    }
    const parents = head ? [head] : [];
    if (mergeHead) parents.push(mergeHead);
    const oid = await git.commit({ ...this.opts, message: message.endsWith('\n') ? message : message + '\n', author, parent: parents });
    await this.clearMerge();
    const br = await this.branch();
    const created = changes.filter(([, h]) => h === 0).length;
    const deleted = changes.filter(([, , , s]) => s === 0).length;
    this.out(`[${br ?? 'detached HEAD'}${head ? '' : ' (root-commit)'} ${short(oid)}] ${message.split('\n')[0]}\n`);
    this.out(` ${changes.length} file${changes.length === 1 ? '' : 's'} changed${created ? `, ${created} created` : ''}${deleted ? `, ${deleted} deleted` : ''}\n`);
    return 0;
  }

  async clearMerge() {
    for (const f of ['MERGE_HEAD', 'MERGE_MSG', CONFLICTS]) await this.remove(join(this.gitdir, f));
  }

  async decorations(): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    const add = (oid: string, name: string) => map.set(oid, [...(map.get(oid) ?? []), name]);
    const br = await this.branch();
    const head = await this.head();
    for (const b of await git.listBranches(this.opts)) {
      const oid = await git.resolveRef({ ...this.opts, ref: `refs/heads/${b}` });
      add(oid, b === br ? `${C.cyan}${C.bold}HEAD -> ${C.green}${b}${C.reset}` : `${C.green}${C.bold}${b}${C.reset}`);
    }
    if (!br && head) add(head, `${C.cyan}${C.bold}HEAD${C.reset}`);
    for (const r of await git.listRemotes(this.opts)) {
      for (const b of await git.listBranches({ ...this.opts, remote: r.remote })) {
        if (b === 'HEAD') continue;
        const oid = await git.resolveRef({ ...this.opts, ref: `refs/remotes/${r.remote}/${b}` }).catch(() => '');
        if (oid) add(oid, `${C.red}${C.bold}${r.remote}/${b}${C.reset}`);
      }
    }
    for (const t of await git.listTags(this.opts)) {
      let oid = await git.resolveRef({ ...this.opts, ref: `refs/tags/${t}` });
      try {
        const tag = await git.readTag({ ...this.opts, oid });
        oid = tag.tag.object;
      } catch {}
      add(oid, `${C.yellow}${C.bold}tag: ${t}${C.reset}`);
    }
    return map;
  }

  async log(args: string[]) {
    const oneline = args.includes('--oneline');
    const all = args.includes('--all');
    const graph = args.includes('--graph');
    let depth: number | undefined;
    const refs: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-n') depth = parseInt(args[++i], 10);
      else if (/^-\d+$/.test(a)) depth = parseInt(a.slice(1), 10);
      else if (a.startsWith('--max-count=')) depth = parseInt(a.slice(12), 10);
      else if (!a.startsWith('-')) refs.push(a);
    }
    const starts: string[] = [];
    if (all) {
      for (const b of await git.listBranches(this.opts)) starts.push(await git.resolveRef({ ...this.opts, ref: `refs/heads/${b}` }));
      for (const r of await git.listRemotes(this.opts))
        for (const b of await git.listBranches({ ...this.opts, remote: r.remote })) if (b !== 'HEAD') starts.push(await git.resolveRef({ ...this.opts, ref: `refs/remotes/${r.remote}/${b}` }));
    }
    for (const r of refs) starts.push(await this.oidOf(r));
    if (!starts.length) {
      const head = await this.head();
      if (!head) this.fatal(`your current branch '${await this.branch()}' does not have any commits yet`);
      starts.push(head);
    }
    // Newest first across all starting points.
    const seen = new Set<string>();
    const commits: { oid: string; commit: any }[] = [];
    for (const s of starts) {
      for (const c of await git.log({ ...this.opts, ref: s })) {
        if (seen.has(c.oid)) continue;
        seen.add(c.oid);
        commits.push(c);
      }
    }
    commits.sort((a, b) => b.commit.committer.timestamp - a.commit.committer.timestamp);
    const deco = await this.decorations();
    const shown = depth !== undefined ? commits.slice(0, depth) : commits;
    for (const { oid, commit } of shown) {
      const d = deco.get(oid);
      const dec = d ? ` ${C.yellow}(${C.reset}${d.join(`${C.yellow}, ${C.reset}`)}${C.yellow})${C.reset}` : '';
      const mark = graph ? (commit.parent.length > 1 ? '*   ' : '* ') : '';
      if (oneline) this.out(`${mark}${C.yellow}${short(oid)}${C.reset}${dec} ${commit.message.split('\n')[0]}\n`);
      else {
        this.out(`${mark}${C.yellow}commit ${oid}${C.reset}${dec}\n`);
        if (commit.parent.length > 1) this.out(`Merge: ${commit.parent.map(short).join(' ')}\n`);
        this.out(`Author: ${commit.author.name} <${commit.author.email}>\nDate:   ${formatDate(commit.author)}\n\n`);
        this.out(commit.message.trimEnd().split('\n').map((l: string) => `    ${l}\n`).join('') + '\n');
      }
    }
    return 0;
  }

  async show(args: string[]) {
    const oid = await this.oidOf(args.find((a) => !a.startsWith('-')) ?? 'HEAD');
    const { commit } = await git.readCommit({ ...this.opts, oid });
    const deco = (await this.decorations()).get(oid);
    this.out(`${C.yellow}commit ${oid}${C.reset}${deco ? ` ${C.yellow}(${C.reset}${deco.join(`${C.yellow}, ${C.reset}`)}${C.yellow})${C.reset}` : ''}\n`);
    if (commit.parent.length > 1) this.out(`Merge: ${commit.parent.map(short).join(' ')}\n`);
    this.out(`Author: ${commit.author.name} <${commit.author.email}>\nDate:   ${formatDate(commit.author)}\n\n`);
    this.out(commit.message.trimEnd().split('\n').map((l: string) => `    ${l}\n`).join('') + '\n');
    if (commit.parent.length <= 1) await this.diffTrees(commit.parent[0] ? git.TREE({ ref: commit.parent[0] }) : null, git.TREE({ ref: oid }), []);
    return 0;
  }

  /* ---------- diff ---------- */

  async diff(args: string[]) {
    const staged = args.includes('--staged') || args.includes('--cached');
    const pos = args.filter((a) => !a.startsWith('-'));
    const revs: string[] = [];
    const paths: string[] = [];
    for (const p of pos) {
      if (!paths.length && (await this.oidOf(p).then(() => true, () => false)) && !(await this.exists(this.resolve(p)))) revs.push(p);
      else paths.push(this.rel(p));
    }
    const head = await this.head();
    if (revs.length === 2) return this.diffTrees(git.TREE({ ref: await this.oidOf(revs[0]) }), git.TREE({ ref: await this.oidOf(revs[1]) }), paths);
    if (revs.length === 1) return this.diffTrees(git.TREE({ ref: await this.oidOf(revs[0]) }), staged ? git.STAGE() : git.WORKDIR(), paths, !staged);
    if (staged) return this.diffTrees(head ? git.TREE({ ref: head }) : null, git.STAGE(), paths);
    return this.diffTrees(git.STAGE(), git.WORKDIR(), paths, true);
  }

  async diffTrees(a: any, b: any, paths: string[], workdir = false) {
    const trees = a ? [a, b] : [b];
    const entries: { f: string; ao: string | null; bo: string | null; at: string; bt: string }[] = [];
    const conflicts = workdir ? await this.conflicts() : [];
    await git.walk({
      ...this.opts,
      trees,
      map: async (f, es) => {
        if (f === '.') return true;
        if (paths.length && !paths.some((p) => p === '.' || f === p || f.startsWith(p + '/') || p.startsWith(f + '/'))) return null;
        const [ea, eb] = a ? es : [null, es[0]];
        const ta = ea ? await ea.type() : null;
        const tb = eb ? await eb.type() : null;
        if (ta === 'tree' || tb === 'tree') return true;
        // In the working tree, only files Git tracks count (untracked files aren't in a diff).
        if (workdir && !ea) return null;
        const ao = ea ? await ea.oid() : null;
        const bo = eb ? await eb.oid() : null;
        if (ao === bo && !conflicts.includes(f)) return null;
        const text = async (e: any) => {
          if (!e) return '';
          // Index entries know only their object id, so read the blob for those.
          const c = (await e.content()) ?? (await git.readBlob({ ...this.opts, oid: await e.oid() })).blob;
          return c ? new TextDecoder().decode(c) : '';
        };
        entries.push({ f, ao, bo, at: await text(ea), bt: await text(eb) });
        return true;
      },
    });
    for (const e of entries) {
      this.out(`${C.bold}diff --git a/${e.f} b/${e.f}${C.reset}\n`);
      if (!e.ao) this.out(`${C.bold}new file mode 100644${C.reset}\n`);
      if (!e.bo) this.out(`${C.bold}deleted file mode 100644${C.reset}\n`);
      if (e.ao && e.bo) this.out(`${C.bold}index ${short(e.ao)}..${short(e.bo)}${C.reset}\n`);
      if (/\0/.test(e.at) || /\0/.test(e.bt)) {
        this.out(`Binary files ${e.ao ? 'a/' + e.f : '/dev/null'} and ${e.bo ? 'b/' + e.f : '/dev/null'} differ\n`);
        continue;
      }
      this.out(`${C.bold}--- ${e.ao ? 'a/' + e.f : '/dev/null'}${C.reset}\n${C.bold}+++ ${e.bo ? 'b/' + e.f : '/dev/null'}${C.reset}\n`);
      this.out(unifiedDiff(e.at, e.bt));
    }
    return 0;
  }

  /* ---------- branches ---------- */

  async branchCmd(args: string[]) {
    const del = args.includes('-d') || args.includes('-D') || args.includes('--delete');
    const force = args.includes('-D');
    const showAll = args.includes('-a') || args.includes('--all');
    const verbose = args.includes('-v') || args.includes('-vv');
    const pos = args.filter((a) => !a.startsWith('-'));
    const cur = await this.branch();
    if (del) {
      if (!pos.length) this.fatal('branch name required');
      for (const b of pos) {
        if (b === cur) this.fatal(`cannot delete branch '${b}' used by worktree at '${tilde(this.dir)}'`);
        let oid: string;
        try {
          oid = await git.resolveRef({ ...this.opts, ref: `refs/heads/${b}` });
        } catch {
          this.err(`error: branch '${b}' not found.\n`);
          return 1;
        }
        const head = await this.head();
        if (!force && head && !(oid === head || (await git.isDescendent({ ...this.opts, oid: head, ancestor: oid, depth: -1 })))) {
          this.err(`error: the branch '${b}' is not fully merged.\nIf you are sure you want to delete it, run 'git branch -D ${b}'\n`);
          return 1;
        }
        await git.deleteBranch({ ...this.opts, ref: b });
        this.out(`Deleted branch ${b} (was ${short(oid)}).\n`);
      }
      return 0;
    }
    if (pos.length) {
      const name = pos[0];
      if (!(await this.head())) this.fatal(`not a valid object name: '${cur}'`);
      const start = pos[1] ? await this.oidOf(pos[1]) : undefined;
      try {
        await git.branch({ ...this.opts, ref: name, object: start });
      } catch (e: any) {
        if (e?.code === 'AlreadyExistsError') this.fatal(`a branch named '${name}' already exists`);
        if (e?.code === 'InvalidRefNameError') this.fatal(`'${name}' is not a valid branch name`);
        throw e;
      }
      return 0;
    }
    const names = await git.listBranches(this.opts);
    if (cur && !names.includes(cur)) names.push(cur);
    for (const b of names.sort()) {
      let extra = '';
      if (verbose) {
        const oid = await git.resolveRef({ ...this.opts, ref: `refs/heads/${b}` }).catch(() => '');
        if (oid) extra = ` ${C.yellow}${short(oid)}${C.reset} ${(await git.readCommit({ ...this.opts, oid })).commit.message.split('\n')[0]}`;
      }
      this.out(b === cur ? `* ${C.green}${b}${C.reset}${extra}\n` : `  ${b}${extra}\n`);
    }
    if (showAll)
      for (const r of await git.listRemotes(this.opts))
        for (const b of await git.listBranches({ ...this.opts, remote: r.remote })) if (b !== 'HEAD') this.out(`  ${C.red}remotes/${r.remote}/${b}${C.reset}\n`);
    return 0;
  }

  async checkout(args: string[]) {
    const dd = args.indexOf('--');
    if (dd >= 0) return this.restore(args.slice(dd + 1));
    const create = args.includes('-b') || args.includes('-B');
    const pos = args.filter((a) => !a.startsWith('-'));
    if (!pos.length) this.usage('git checkout [-b] <branch>');
    if (create) return this.switchTo(pos[0], true, pos[1]);
    // `git checkout file.py` discards changes to a file.
    const isBranch = await this.refExists(pos[0]);
    if (!isBranch && !(await this.oidOf(pos[0]).then(() => true, () => false))) {
      if (await this.exists(this.resolve(pos[0]))) return this.restore(pos);
      this.err(`error: pathspec '${pos[0]}' did not match any file(s) known to git\n`);
      return 1;
    }
    return this.switchTo(pos[0], false, undefined, !isBranch);
  }

  async switchCmd(args: string[]) {
    const create = args.includes('-c') || args.includes('-C') || args.includes('--create');
    const detach = args.includes('--detach');
    const pos = args.filter((a) => !a.startsWith('-'));
    if (!pos.length) this.fatal('missing branch or commit argument');
    if (!create && !detach && !(await this.refExists(pos[0]))) {
      this.err(`fatal: invalid reference: ${pos[0]}\n`);
      if (await this.oidOf(pos[0]).then(() => true, () => false)) this.err(`hint: to look at an old commit, use: git switch --detach ${pos[0]}\n`);
      return 128;
    }
    return this.switchTo(pos[0], create, pos[1], detach);
  }

  async refExists(name: string) {
    if (await git.resolveRef({ ...this.opts, ref: `refs/heads/${name}` }).then(() => true, () => false)) return true;
    // `git switch feature` creates a local branch from origin/feature, like Git does.
    for (const r of await git.listRemotes(this.opts)) {
      if (await git.resolveRef({ ...this.opts, ref: `refs/remotes/${r.remote}/${name}` }).then(() => true, () => false)) return true;
    }
    return false;
  }

  async switchTo(name: string, create: boolean, start?: string, detach = false) {
    const cur = await this.branch();
    if (create) {
      if (!(await this.head()) && !start) {
        // No commits yet: just point HEAD at the new name.
        await git.writeRef({ ...this.opts, ref: 'HEAD', value: `refs/heads/${name}`, symbolic: true, force: true });
        this.out(`Switched to a new branch '${name}'\n`);
        return 0;
      }
      try {
        await git.branch({ ...this.opts, ref: name, object: start ? await this.oidOf(start) : undefined });
      } catch (e: any) {
        if (e?.code === 'AlreadyExistsError') this.fatal(`a branch named '${name}' already exists`);
        if (e?.code === 'InvalidRefNameError') this.fatal(`'${name}' is not a valid branch name`);
        throw e;
      }
    } else if (name === cur) {
      this.out(`Already on '${name}'\n`);
      return 0;
    }
    if (await this.exists(join(this.gitdir, 'MERGE_HEAD'))) this.fatal('you need to resolve your current merge first (or run "git merge --abort")');
    const local = !detach && (await git.resolveRef({ ...this.opts, ref: `refs/heads/${name}` }).then(() => true, () => false));
    let tracking = '';
    if (!detach && !local) {
      for (const r of await git.listRemotes(this.opts)) {
        const oid = await git.resolveRef({ ...this.opts, ref: `refs/remotes/${r.remote}/${name}` }).catch(() => '');
        if (oid) {
          await git.writeRef({ ...this.opts, ref: `refs/heads/${name}`, value: oid });
          await this.setUpstream(name, r.remote, name);
          tracking = `branch '${name}' set up to track '${r.remote}/${name}'.\n`;
          break;
        }
      }
    }
    try {
      await git.checkout({ ...this.opts, ref: detach ? await this.oidOf(name) : name });
    } catch (e: any) {
      if (e?.code === 'CheckoutConflictError') {
        if (create) await git.deleteBranch({ ...this.opts, ref: name });
        this.err(`error: Your local changes to the following files would be overwritten by checkout:\n${(e.data?.filepaths ?? []).map((f: string) => `\t${f}\n`).join('')}Please commit your changes or stash them before you switch branches.\nAborting\n`);
        return 1;
      }
      throw e;
    }
    this.res.changed = true;
    if (tracking) this.out(tracking);
    if (detach) {
      this.out(`Note: switching to '${name}'.\n\nYou are in 'detached HEAD' state. You can look around and make experimental\nchanges, but to keep commits, make a branch: git switch -c <new-branch-name>\nTo go back: git switch ${cur ?? 'main'}\n\nHEAD is now at ${short(await this.oidOf(name))}\n`);
    } else {
      this.out(create ? `Switched to a new branch '${name}'\n` : `Switched to branch '${name}'\n`);
      if (!create) await this.trackingInfo(name);
    }
    return 0;
  }

  async tag(args: string[]) {
    const del = args.includes('-d');
    const pos = args.filter((a) => !a.startsWith('-'));
    if (del) {
      for (const t of pos) {
        await git.deleteTag({ ...this.opts, ref: t });
        this.out(`Deleted tag '${t}'\n`);
      }
      return 0;
    }
    if (!pos.length) {
      for (const t of (await git.listTags(this.opts)).sort()) this.out(t + '\n');
      return 0;
    }
    try {
      await git.tag({ ...this.opts, ref: pos[0], object: pos[1] ? await this.oidOf(pos[1]) : undefined });
    } catch (e: any) {
      if (e?.code === 'AlreadyExistsError') this.fatal(`tag '${pos[0]}' already exists`);
      throw e;
    }
    return 0;
  }

  /* ---------- merge ---------- */

  async merge(args: string[]) {
    if (args.includes('--abort')) {
      if (!(await this.exists(join(this.gitdir, 'MERGE_HEAD')))) this.fatal('There is no merge to abort (MERGE_HEAD missing).');
      const br = await this.branch();
      await git.checkout({ ...this.opts, ref: br ?? (await this.head())!, force: true });
      await this.clearMerge();
      this.res.changed = true;
      return 0;
    }
    const noFf = args.includes('--no-ff');
    const msgIdx = args.indexOf('-m');
    const pos = args.filter((a, i) => !a.startsWith('-') && (msgIdx < 0 || i !== msgIdx + 1));
    if (!pos.length) {
      const br = await this.branch();
      const up = br && (await this.upstream(br));
      if (!up) this.fatal('No remote for the current branch.');
      pos.push(`${up.remote}/${up.branch}`);
    }
    return this.mergeRef(pos[0], { noFf, message: msgIdx >= 0 ? args[msgIdx + 1] : undefined });
  }

  async mergeRef(theirs: string, o: { noFf?: boolean; message?: string } = {}) {
    if (await this.exists(join(this.gitdir, 'MERGE_HEAD'))) this.fatal('You have not concluded your merge (MERGE_HEAD exists).\nPlease, commit your changes before you merge.');
    const br = await this.branch();
    if (!br) this.fatal('merging needs a branch: switch to one first');
    const theirOid = await this.oidOf(theirs);
    const ours = await this.head();
    if (!ours) {
      // Nothing here yet: just take their commits.
      await git.writeRef({ ...this.opts, ref: `refs/heads/${br}`, value: theirOid, force: true });
      await git.checkout({ ...this.opts, ref: br, force: true });
      this.res.changed = true;
      return 0;
    }
    const dirty = await this.dirty();
    if (dirty.length) {
      this.err(`error: Your local changes to the following files would be overwritten by merge:\n${dirty.map((f) => `\t${f}\n`).join('')}Please commit your changes or stash them before you merge.\nAborting\n`);
      return 1;
    }
    if (ours === theirOid || (await git.isDescendent({ ...this.opts, oid: ours, ancestor: theirOid, depth: -1 }))) {
      this.out('Already up to date.\n');
      return 0;
    }
    const author = await this.author();
    const name = theirs.includes('/') ? `remote-tracking branch '${theirs}'` : `branch '${theirs}'`;
    const message = o.message ?? `Merge ${name}${br !== 'main' && br !== 'master' ? ` into ${br}` : ''}`;
    try {
      const theirArg = (await git.resolveRef({ ...this.opts, ref: theirs }).then(() => true, () => false)) ? theirs : theirOid;
      const r = await git.merge({ ...this.opts, ours: br, theirs: theirArg, author, message, fastForward: !o.noFf, abortOnConflict: false });
      await git.checkout({ ...this.opts, ref: br, force: true });
      this.res.changed = true;
      if (r.fastForward) this.out(`Updating ${short(ours)}..${short(theirOid)}\nFast-forward\n`);
      else this.out(`Merge made by the 'ort' strategy.\n`);
      await this.stat(ours, r.oid!);
      return 0;
    } catch (e: any) {
      if (e?.code !== 'MergeConflictError') throw e;
      const all = [...new Set([...(e.data?.bothModified ?? []), ...(e.data?.deleteByUs ?? []), ...(e.data?.deleteByTheirs ?? [])])];
      await this.fs.writeFile(join(this.gitdir, 'MERGE_HEAD'), theirOid + '\n', 'utf8');
      await this.fs.writeFile(join(this.gitdir, 'MERGE_MSG'), message + '\n', 'utf8');
      await this.fs.writeFile(join(this.gitdir, CONFLICTS), all.join('\n'), 'utf8');
      this.res.changed = true;
      for (const f of e.data?.bothModified ?? []) this.out(`Auto-merging ${f}\nCONFLICT (content): Merge conflict in ${f}\n`);
      for (const f of e.data?.deleteByUs ?? []) this.out(`CONFLICT (modify/delete): ${f} deleted in HEAD and modified in ${theirs}.\n`);
      for (const f of e.data?.deleteByTheirs ?? []) this.out(`CONFLICT (modify/delete): ${f} deleted in ${theirs} and modified in HEAD.\n`);
      this.out('Automatic merge failed; fix conflicts and then commit the result.\n');
      return 1;
    }
  }

  async stat(from: string, to: string) {
    const changed: string[] = [];
    await git.walk({
      ...this.opts,
      trees: [git.TREE({ ref: from }), git.TREE({ ref: to })],
      map: async (f, [a, b]) => {
        if (f === '.') return true;
        if ((await a?.type()) === 'tree' || (await b?.type()) === 'tree') return true;
        if ((await a?.oid()) !== (await b?.oid())) changed.push(f);
        return true;
      },
    });
    for (const f of changed) this.out(` ${f}\n`);
    if (changed.length) this.out(` ${changed.length} file${changed.length === 1 ? '' : 's'} changed\n`);
  }

  /* ---------- remotes ---------- */

  async remote(args: string[]) {
    const [sub, ...rest] = args;
    if (!sub || sub === '-v') {
      for (const r of await git.listRemotes(this.opts)) {
        if (sub === '-v') this.out(`${r.remote}\t${tilde(r.url)} (fetch)\n${r.remote}\t${tilde(r.url)} (push)\n`);
        else this.out(r.remote + '\n');
      }
      return 0;
    }
    if (sub === 'add') {
      const [name, url] = rest.filter((a) => !a.startsWith('-'));
      if (!name || !url) this.usage('git remote add <name> <path>');
      const path = await this.remotePath(url, this.cwd);
      if ((await git.listRemotes(this.opts)).some((r) => r.remote === name)) this.fatal(`remote ${name} already exists.`);
      await git.addRemote({ ...this.opts, remote: name, url: path });
      if (!(await this.isBare(path)) && !(await this.isDir(join(path, '.git'))))
        this.err(`warning: there is no repository at ${tilde(path)} yet.\nhint: create one with: git init --bare ${tilde(path)}\n`);
      return 0;
    }
    if (sub === 'remove' || sub === 'rm') {
      if (!rest[0]) this.usage('git remote remove <name>');
      if (!(await git.listRemotes(this.opts)).some((r) => r.remote === rest[0])) this.fatal(`No such remote: '${rest[0]}'`);
      await git.deleteRemote({ ...this.opts, remote: rest[0] });
      for (const b of await git.listBranches({ ...this.opts, remote: rest[0] })) await git.deleteRef({ ...this.opts, ref: `refs/remotes/${rest[0]}/${b}` }).catch(() => {});
      return 0;
    }
    if (sub === 'get-url') {
      const r = (await git.listRemotes(this.opts)).find((x) => x.remote === rest[0]);
      if (!r) this.fatal(`No such remote '${rest[0]}'`);
      this.out(tilde(r.url) + '\n');
      return 0;
    }
    this.err(`error: unknown subcommand: '${sub}'\n`);
    return 129;
  }

  async remoteDir(name: string): Promise<string> {
    const r = (await git.listRemotes(this.opts)).find((x) => x.remote === name);
    if (!r) this.fatal(`'${name}' does not appear to be a git repository\nfatal: Could not read from remote repository.\n\nhint: add one with: git remote add ${name} ~/.remotes/${name}.git`);
    if (await this.isBare(r.url)) return r.url;
    if (await this.isDir(join(r.url, '.git'))) return join(r.url, '.git');
    this.fatal(`'${tilde(r.url)}' does not appear to be a git repository\nhint: create it with: git init --bare ${tilde(r.url)}`);
  }

  /** Lists a repository's branches with their commit ids. */
  async remoteBranches(gitdir: string) {
    const o = { fs: this.fs, gitdir, cache: this.cache };
    const out: Record<string, string> = {};
    for (const b of await git.listBranches(o)) out[b] = await git.resolveRef({ ...o, ref: `refs/heads/${b}` });
    return out;
  }

  /** Copies the remote's objects here and updates refs/remotes/<name>/*. Returns the remote's branches. */
  async fetchFrom(name: string, gitdir: string, quiet = false): Promise<string[]> {
    await this.copyObjects(gitdir, this.gitdir);
    const theirs = await this.remoteBranches(gitdir);
    const lines: string[] = [];
    for (const [b, oid] of Object.entries(theirs)) {
      const ref = `refs/remotes/${name}/${b}`;
      const old = await git.resolveRef({ ...this.opts, ref }).catch(() => null);
      if (old === oid) continue;
      await git.writeRef({ ...this.opts, ref, value: oid, force: true });
      if (!old) lines.push(` * [new branch]      ${b.padEnd(10)} -> ${name}/${b}\n`);
      else {
        const ff = await git.isDescendent({ ...this.opts, oid, ancestor: old, depth: -1 }).catch(() => false);
        lines.push(`   ${short(old)}${ff ? '..' : '...'}${short(oid)}  ${b.padEnd(10)} -> ${name}/${b}${ff ? '' : '  (forced update)'}\n`);
      }
    }
    // Branches deleted on the remote stay until `git fetch --prune`, like Git.
    if (lines.length && !quiet) this.err(`From ${tilde(gitdir)}\n` + lines.join(''));
    return Object.keys(theirs);
  }

  async fetch(args: string[]) {
    const prune = args.includes('--prune') || args.includes('-p');
    const all = args.includes('--all');
    const pos = args.filter((a) => !a.startsWith('-'));
    const remotes = all ? (await git.listRemotes(this.opts)).map((r) => r.remote) : [pos[0] ?? (await this.defaultRemote())];
    for (const name of remotes) {
      const branches = await this.fetchFrom(name, await this.remoteDir(name));
      if (prune)
        for (const b of await git.listBranches({ ...this.opts, remote: name }))
          if (b !== 'HEAD' && !branches.includes(b)) {
            await git.deleteRef({ ...this.opts, ref: `refs/remotes/${name}/${b}` });
            this.err(` - [deleted]         (none)     -> ${name}/${b}\n`);
          }
    }
    return 0;
  }

  async defaultRemote() {
    const br = await this.branch();
    const up = br && (await this.upstream(br));
    if (up) return up.remote;
    const remotes = await git.listRemotes(this.opts);
    if (!remotes.length) this.fatal('No remote repository specified.\nhint: add one with: git remote add origin ~/.remotes/NAME.git');
    return remotes.find((r) => r.remote === 'origin')?.remote ?? remotes[0].remote;
  }

  async upstream(br: string) {
    const remote = (await git.getConfig({ ...this.opts, path: `branch.${br}.remote` })) as string | undefined;
    const merge = (await git.getConfig({ ...this.opts, path: `branch.${br}.merge` })) as string | undefined;
    return remote && merge ? { remote, branch: merge.replace(/^refs\/heads\//, '') } : null;
  }

  async setUpstream(br: string, remote: string, rbranch: string) {
    await git.setConfig({ ...this.opts, path: `branch.${br}.remote`, value: remote });
    await git.setConfig({ ...this.opts, path: `branch.${br}.merge`, value: `refs/heads/${rbranch}` });
  }

  async pull(args: string[]) {
    const pos = args.filter((a) => !a.startsWith('-'));
    const br = await this.branch();
    if (!br) this.fatal('You are not currently on a branch.');
    const up = await this.upstream(br);
    const remote = pos[0] ?? up?.remote ?? (await this.defaultRemote());
    const rbranch = pos[1] ?? (up && up.remote === remote ? up.branch : undefined);
    await this.fetchFrom(remote, await this.remoteDir(remote));
    if (!rbranch) {
      this.err(`There is no tracking information for the current branch.\nPlease specify which branch you want to merge with, for example:\n\n    git pull ${remote} ${br}\n\nIf you wish to set tracking information for this branch you can do so with:\n\n    git branch --set-upstream-to=${remote}/${br} ${br}\n`);
      return 1;
    }
    if (!(await git.resolveRef({ ...this.opts, ref: `refs/remotes/${remote}/${rbranch}` }).then(() => true, () => false))) this.fatal(`couldn't find remote ref ${rbranch}`);
    return this.mergeRef(`${remote}/${rbranch}`);
  }

  async push(args: string[]) {
    const setUp = args.includes('-u') || args.includes('--set-upstream');
    const force = args.includes('-f') || args.includes('--force');
    const del = args.includes('-d') || args.includes('--delete');
    const pos = args.filter((a) => !a.startsWith('-'));
    const br = await this.branch();
    const up = br ? await this.upstream(br) : null;
    let remote = pos[0];
    let specs = pos.slice(1);
    if (!remote) {
      if (!br) this.fatal('You are not currently on a branch.');
      if (!up) {
        const remotes = await git.listRemotes(this.opts);
        if (!remotes.length) this.fatal('No configured push destination.\nhint: add one with: git remote add origin ~/.remotes/NAME.git\nhint: then: git push -u origin ' + br);
        this.fatal(`The current branch ${br} has no upstream branch.\nTo push the current branch and set the remote as upstream, use\n\n    git push --set-upstream ${remotes[0].remote} ${br}\n`);
      }
      remote = up.remote;
      specs = [`${br}:${up.branch}`];
    }
    if (!specs.length) {
      if (!br) this.fatal('You are not currently on a branch.');
      specs = [up && up.remote === remote ? `${br}:${up.branch}` : br];
    }
    const rdir = await this.remoteDir(remote);
    const bare = await this.isBare(rdir);
    const rbranches = await this.remoteBranches(rdir);
    const lines: string[] = [];
    let failed = false;
    for (const spec of specs) {
      const [src, dst = src] = spec.split(':');
      const ro = { fs: this.fs, gitdir: rdir, cache: this.cache };
      if (del) {
        if (!rbranches[src]) {
          this.err(`error: unable to delete '${src}': remote ref does not exist\n`);
          failed = true;
          continue;
        }
        await git.deleteRef({ ...ro, ref: `refs/heads/${src}` });
        await git.deleteRef({ ...this.opts, ref: `refs/remotes/${remote}/${src}` }).catch(() => {});
        lines.push(` - [deleted]         ${src}\n`);
        continue;
      }
      let oid: string;
      try {
        oid = await this.oidOf(src);
      } catch {
        this.err(`error: src refspec ${src} does not match any\n`);
        failed = true;
        continue;
      }
      const old = rbranches[dst];
      if (old === oid) {
        lines.push('');
        if (setUp) await this.setUpstream(src, remote, dst);
        continue;
      }
      if (!bare) {
        const rhead = /ref: refs\/heads\/(.+)/.exec((await this.readText(join(rdir, 'HEAD'))) ?? '')?.[1]?.trim();
        if (rhead === dst) {
          this.err(`remote: error: refusing to update checked out branch: refs/heads/${dst}\nhint: push to a bare repository instead (git init --bare ~/.remotes/NAME.git)\n`);
          lines.push(` ! [remote rejected] ${src} -> ${dst} (branch is currently checked out)\n`);
          failed = true;
          continue;
        }
      }
      if (old && !force) {
        const haveOld = await git.readCommit({ ...this.opts, oid: old }).then(() => true, () => false);
        const ff = haveOld && (await git.isDescendent({ ...this.opts, oid, ancestor: old, depth: -1 }));
        if (!ff) {
          lines.push(` ${C.red}! [rejected]${C.reset}        ${src} -> ${dst} (${haveOld ? 'non-fast-forward' : 'fetch first'})\n`);
          this.err(`To ${tilde(rdir)}\n` + lines.join(''));
          this.err(`${C.red}error: failed to push some refs to '${tilde(rdir)}'${C.reset}\nhint: Updates were rejected because the remote contains work that you do not\nhint: have locally. This is usually caused by another repository pushing to\nhint: the same ref. Integrate the remote changes (e.g. 'git pull') before\nhint: pushing again.\n`);
          return 1;
        }
      }
      await this.copyObjects(this.gitdir, rdir);
      await git.writeRef({ ...ro, ref: `refs/heads/${dst}`, value: oid, force: true });
      // An empty bare repository's HEAD should name a branch that exists, so clones check it out.
      const rhead = /ref: refs\/heads\/(.+)/.exec((await this.readText(join(rdir, 'HEAD'))) ?? '')?.[1]?.trim();
      if (!Object.keys(rbranches).length && rhead !== dst) await git.writeRef({ ...ro, ref: 'HEAD', value: `refs/heads/${dst}`, symbolic: true, force: true });
      await git.writeRef({ ...this.opts, ref: `refs/remotes/${remote}/${dst}`, value: oid, force: true });
      if (setUp) {
        await this.setUpstream(src, remote, dst);
        this.out(`branch '${src}' set up to track '${remote}/${dst}'.\n`);
      }
      lines.push(old ? `   ${short(old)}${force ? '...' : '..'}${short(oid)}  ${src} -> ${dst}${force ? ' (forced update)' : ''}\n` : ` * [new branch]      ${src} -> ${dst}\n`);
    }
    const real = lines.filter(Boolean);
    if (!real.length && !failed) this.err('Everything up-to-date\n');
    else if (real.length) this.err(`To ${tilde(rdir)}\n` + real.join(''));
    return failed ? 1 : 0;
  }
}

/* ---------------- helpers ---------------- */

function formatDate(a: { timestamp: number; timezoneOffset: number }) {
  const d = new Date((a.timestamp - a.timezoneOffset * 60) * 1000);
  const off = -a.timezoneOffset;
  const sign = off >= 0 ? '+' : '-';
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const mm = String(Math.abs(off) % 60).padStart(2, '0');
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n: number) => String(n).padStart(2, '0');
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${d.getUTCDate()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} ${d.getUTCFullYear()} ${sign}${hh}${mm}`;
}

/** A minimal Git-style config file reader/writer ("section.key" and "section.sub.key"). */
export function parseIni(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const s = /^\[\s*([^\s"\]]+)(?:\s+"([^"]*)")?\s*\]$/.exec(line);
    if (s) {
      section = s[2] !== undefined ? `${s[1]}.${s[2]}` : s[1];
      continue;
    }
    const kv = /^([^=\s]+)\s*(?:=\s*(.*))?$/.exec(line);
    if (kv && section) out[`${section}.${kv[1]}`] = (kv[2] ?? 'true').replace(/^"(.*)"$/, '$1');
  }
  return out;
}
async function readIni(fs: GitFs, path: string) {
  try {
    return parseIni(await fs.readFile(path, { encoding: 'utf8' }));
  } catch {
    return {};
  }
}
function writeIni(values: Record<string, string>) {
  const sections = new Map<string, string[]>();
  for (const [k, v] of Object.entries(values)) {
    const i = k.lastIndexOf('.');
    const sec = k.slice(0, i);
    const sk = sec.includes('.') ? `${sec.slice(0, sec.indexOf('.'))} "${sec.slice(sec.indexOf('.') + 1)}"` : sec;
    sections.set(sk, [...(sections.get(sk) ?? []), `\t${k.slice(i + 1)} = ${v}`]);
  }
  return [...sections].map(([s, lines]) => `[${s}]\n${lines.join('\n')}\n`).join('');
}

/** A unified diff of two texts (Myers-style LCS), with 3 lines of context. */
export function unifiedDiff(a: string, b: string): string {
  const A = a === '' ? [] : a.replace(/\n$/, '').split('\n');
  const B = b === '' ? [] : b.replace(/\n$/, '').split('\n');
  const n = A.length;
  const m = B.length;
  // LCS table; files in a course are small, so O(n*m) is fine. Big files get a plain replace.
  let ops: [' ' | '-' | '+', string][] = [];
  if (n * m > 4_000_000) ops = [...A.map((l) => ['-', l] as [' ' | '-' | '+', string]), ...B.map((l) => ['+', l] as [' ' | '-' | '+', string])];
  else {
    const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) {
        ops.push([' ', A[i]]);
        i++;
        j++;
      } else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) ops.push(['+', B[j++]]);
      else ops.push(['-', A[i++]]);
    }
  }
  // Group into hunks.
  const out: string[] = [];
  const ctx = 3;
  let k = 0;
  while (k < ops.length) {
    while (k < ops.length && ops[k][0] === ' ') k++;
    if (k >= ops.length) break;
    let start = Math.max(0, k - ctx);
    let end = k;
    while (end < ops.length) {
      if (ops[end][0] !== ' ') {
        end++;
        continue;
      }
      let run = 0;
      while (end + run < ops.length && ops[end + run][0] === ' ') run++;
      if (end + run >= ops.length || run > ctx * 2) {
        end = Math.min(ops.length, end + ctx);
        break;
      }
      end += run;
    }
    let aStart = 0;
    let bStart = 0;
    for (let x = 0; x < start; x++) {
      if (ops[x][0] !== '+') aStart++;
      if (ops[x][0] !== '-') bStart++;
    }
    const hunk = ops.slice(start, end);
    const aLen = hunk.filter((o) => o[0] !== '+').length;
    const bLen = hunk.filter((o) => o[0] !== '-').length;
    out.push(`${C.cyan}@@ -${aLen ? aStart + 1 : aStart},${aLen} +${bLen ? bStart + 1 : bStart},${bLen} @@${C.reset}\n`);
    for (const [t, l] of hunk) out.push(t === '-' ? `${C.red}-${l}${C.reset}\n` : t === '+' ? `${C.green}+${l}${C.reset}\n` : ` ${l}\n`);
    k = end;
    start = end;
  }
  if (a && !a.endsWith('\n') && b.endsWith('\n')) out.push('\\ No newline at end of file\n');
  return out.join('');
}

/* ---------------- for the Source Control pane ---------------- */

export interface RepoChange {
  path: string;
  /** A added, M modified, D deleted, U untracked, C conflict. */
  kind: 'A' | 'M' | 'D' | 'U' | 'C';
}
export interface RepoStatus {
  dir: string;
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  merging: boolean;
  staged: RepoChange[];
  changes: RepoChange[];
  branches: string[];
  remotes: { name: string; url: string }[];
  log: { oid: string; message: string; author: string; timestamp: number; parents: number; refs: string[] }[];
}

/** Repositories in the workspace: ~ itself and folders up to two levels down. */
export async function findRepos(fs: GitFs): Promise<string[]> {
  const found: string[] = [];
  const isDir = async (p: string) => {
    try {
      return (await fs.stat(p)).isDirectory();
    } catch {
      return false;
    }
  };
  const scan = async (d: string, depth: number) => {
    if (await isDir(join(d, '.git'))) found.push(d);
    if (depth >= 2) return;
    let names: string[] = [];
    try {
      names = await fs.readdir(d);
    } catch {}
    for (const n of names.sort()) {
      if (n.startsWith('.') || n === '__pycache__' || n === 'node_modules') continue;
      if (await isDir(join(d, n))) await scan(join(d, n), depth + 1);
    }
  };
  await scan(HOME, 0);
  return found;
}

export async function repoStatus(fs: GitFs, dir: string): Promise<RepoStatus> {
  const g = new Git(fs, dir, { code: 0, out: [], changed: false });
  g.dir = dir;
  g.gitdir = join(dir, '.git');
  const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
  const branch = (await g.branch()) ?? null;
  const head = await g.head();
  const conflicts = await g.conflicts();
  const staged: RepoChange[] = [];
  const changes: RepoChange[] = conflicts.map((path) => ({ path, kind: 'C' as const }));
  for (const [f, h, w, s] of await g.matrix()) {
    if (conflicts.includes(f)) continue;
    if (h === 0 && s !== 0) staged.push({ path: f, kind: 'A' });
    else if (h === 1 && s === 0) staged.push({ path: f, kind: 'D' });
    else if (h === 1 && (s === 2 || s === 3)) staged.push({ path: f, kind: 'M' });
    if (s === 0) {
      if (w !== 0) changes.push({ path: f, kind: 'U' });
    } else if (w === 0) changes.push({ path: f, kind: 'D' });
    else if (s === 3 || (s === 1 && w === 2)) changes.push({ path: f, kind: 'M' });
  }
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  if (branch) {
    const up = await g.upstream(branch);
    if (up) {
      upstream = `${up.remote}/${up.branch}`;
      const r = await git.resolveRef({ ...g.opts, ref: `refs/remotes/${upstream}` }).catch(() => null);
      if (r && head) [ahead, behind] = await g.aheadBehind(head, r);
    }
  }
  const log: RepoStatus['log'] = [];
  if (head) {
    const deco = await g.decorations();
    for (const c of await git.log({ ...g.opts, ref: 'HEAD', depth: 30 })) {
      log.push({
        oid: c.oid,
        message: c.commit.message.split('\n')[0],
        author: c.commit.author.name,
        timestamp: c.commit.author.timestamp,
        parents: c.commit.parent.length,
        refs: (deco.get(c.oid) ?? []).map(strip),
      });
    }
  }
  return {
    dir,
    branch,
    head,
    upstream,
    ahead,
    behind,
    merging: await g.exists(join(g.gitdir, 'MERGE_HEAD')),
    staged,
    changes,
    branches: await git.listBranches(g.opts),
    remotes: (await git.listRemotes(g.opts)).map((r) => ({ name: r.remote, url: tilde(r.url) })),
    log,
  };
}

/** The committed (HEAD) text of a file, for showing a diff in the editor. */
export async function headText(fs: GitFs, dir: string, filepath: string): Promise<string | null> {
  try {
    const oid = await git.resolveRef({ fs, dir, ref: 'HEAD' });
    const { blob } = await git.readBlob({ fs, dir, oid, filepath });
    return new TextDecoder().decode(blob);
  } catch {
    return null;
  }
}
