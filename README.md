# pycode

Python for data science in the browser, with an editor that feels like VS Code. Students can write notebooks and `.py` scripts and use a small terminal. There's nothing to install, and it works offline.

- **Scripts:** a Monaco editor (the editor inside VS Code) with IntelliSense from Jedi (completions, hover help, signatures, go to definition), and linting and formatting from Ruff. Press **F5** to run the file in the terminal; `input()` works.
- **Notebooks:** `.ipynb` files with code and Markdown cells, tables, charts and rich output, a Variables panel, and inline `input()`. Files are standard Jupyter format, so they open in Jupyter, VS Code and Colab.
- **Terminal:** `python file.py args`, `python` (REPL), `python -m`, `pip install`, `pip list`, `pytest`, `ls`, `cd`, `cat`, `head`, `tail`, `grep`, `wc`, `mkdir`, `rm`, `cp`, `mv`, `echo`, pipes (`|`), `&&` and `>` / `>>` redirection. Type `help` in the terminal for the full list.
- **Git practice:** a `git` command in the terminal (init, status, add, commit, log, diff, branch, switch, merge, remote, push, pull, fetch, clone and more) and a VS Code-style **Source Control** view on the left with staging, commit, sync, branches, merge conflicts and a commit graph. Each button in the view runs the matching `git` command in the terminal, so students learn the commands. It runs on [isomorphic-git](https://isomorphic-git.org) against the same files. "Remotes" are bare repositories in the browser (e.g. `git init --bare ~/.remotes/class.git`), so push, pull and clone work offline and nothing is sent to a server or proxy. Clone a remote into a second folder to practise working with a teammate.
- **Packages:** numpy, pandas, Polars, DuckDB, pyarrow, matplotlib, seaborn, scipy, scikit-learn, statsmodels, openpyxl and pytest are bundled and work offline. Other pure-Python packages can be added with `pip install` while online.
- **Files** are kept in the browser (IndexedDB) on the student's computer. Students can upload files (or drag and drop them) and download them from the Explorer. A top-of-page reminder offers a ZIP backup of all project files and pycode browser data whenever it has changed; closing the page then triggers the browser's standard leave-site warning. Backups can be restored from Settings & help; restoring replaces current files and saved browser data, with a confirmation when the workspace is not empty.

Python runs on [Pyodide](https://pyodide.org) (CPython compiled to WebAssembly), in a background worker so the page stays responsive. A startup warning appears if the browser lacks WebAssembly stack switching, which some Python features need.

## Ways to open it

1. **Install from GitHub Pages (recommended).** Open the site in Chrome or Edge and click the install icon in the address bar. pycode then opens from the Start menu or desktop like a normal app, and works offline.
2. **One file.** Download `pycode.html` (linked from the Settings & help panel and attached to each CI run). Double-click it to open it in Chrome or Edge, with or without internet. The single file bundles numpy, pandas, matplotlib and pytest. The others download the first time they're imported, if you're online.

Files are stored per browser *and* per address. The installed app and the single file each have their own separate files.

## Develop

```bash
npm install
npm run fetch-packages   # downloads the bundled Python wheels into vendor/ (needs internet)
npm run dev
npm run check            # type-check
npm run build            # dist/ (web + service worker) and dist/pycode.html (single file)
npm test                 # end-to-end tests in Chrome for both builds
```

`fetch-packages` gets wheels from the Pyodide CDN, and falls back to PyPI for pure-Python packages.

## Deploy

Every push to `main` runs `.github/workflows/deploy.yml`. It downloads the packages, type-checks, builds, runs the browser tests and publishes `dist/` to GitHub Pages. To turn it on once, go to the repository's **Settings → Pages** and set **Source** to **GitHub Actions**.

## How it fits together

| Part | Where |
| --- | --- |
| Python worker (Pyodide, file system, input, interrupts) | `src/python/worker.ts`, `src/python/kernel.py` |
| Main-thread client | `src/python/client.ts` |
| Editor, IntelliSense, Ruff | `src/editor/` |
| Terminal shell | `src/terminal/shell.ts` |
| Git (isomorphic-git in the Python worker, in-browser remotes) and Source Control view | `src/git/`, `src/components/SourceControl.svelte` |
| Notebook | `src/components/Notebook.svelte`, `Output.svelte` |
| Asset bundling (gzip, single-file embedding) | `vite.config.ts`, `src/lib/assets.ts` |
| Service worker and PWA manifest | `scripts/after-build.mjs` |

On the hosted site, the service worker adds cross-origin isolation headers. That lets **Ctrl+C** stop a running program without restarting Python. When a page is opened from disk, Ctrl+C restarts Python instead. Notebook variables are lost; files are not.

## License

MIT
