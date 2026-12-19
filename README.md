# csharpcode

C# in the browser, with an editor that feels like VS Code. Students can write `.cs` programs, run them in a small terminal and try things out in interactive C#. There's nothing to install, and it works offline.

csharpcode is the C# sibling of [pycode](https://github.com/onyekaugochukwu/pycode): the same editor, terminal, files and backups, with the Python engine swapped for the real C# compiler. Notebooks are left out.

- **Programs:** a Monaco editor (the editor inside VS Code) with IntelliSense from Roslyn, the compiler behind Visual Studio (completions, hover help, signatures, go to definition, live errors and warnings, formatting). Press **F5** to run the file in the terminal. C# 14 with top-level statements, implicit usings and nullable checks, on .NET 10.
- **Console programs work like they do in a real terminal:** `Console.ReadLine`, `Console.ReadKey` (arrow keys too), `Console.KeyAvailable`, colours, `Console.Clear`, `SetCursorPosition`, `CursorVisible` and `WindowWidth`. .NET for WebAssembly doesn't support these out of the box, so csharpcode adds them (see below).
- **Terminal:** `dotnet run file.cs args`, `dotnet run` (a folder of `.cs` files), `dotnet build`, `dotnet test` (xUnit-style `[Fact]`, `[Theory]`, `[InlineData]` and `Assert`), `dotnet add package`, `dotnet new console`, `csharp` (interactive C#), `ls`, `cd`, `cat`, `head`, `tail`, `grep`, `wc`, `mkdir`, `rm`, `cp`, `mv`, `echo`, pipes (`|`), `&&` and `>` / `>>` redirection. Type `help` in the terminal for the full list.
- **NuGet packages:** `dotnet add package Humanizer.Core` (or a `#:package` line at the top of a file, as in .NET 10's file-based programs) downloads the package from nuget.org while online. After that it works offline.
- **XAML practice:** open a `.xaml` file and a live preview draws it beside the editor as you type. WPF itself can't run in a browser, so the preview uses [OpenSilver](https://opensilver.net), an open-source reimplementation of WPF/Silverlight XAML on WebAssembly (the engine behind [XAML.io](https://xaml.io)). It covers the common layout panels and controls; event handlers and code-behind aren't run. Hosted site only: the single file leaves it out to stay small.
- **Files** are kept in the browser (IndexedDB) on the student's computer, with upload, download, drag and drop, and ZIP backups exactly as in pycode.

## How it works

The C# compiler ([Roslyn](https://github.com/dotnet/roslyn)) runs on .NET 10 compiled to WebAssembly (the Mono runtime that Blazor uses), in a background worker so the page stays responsive. When you press F5 it compiles your files to a .NET assembly in memory and loads it into the same runtime, the way `dotnet run` would.

Console interactivity is the hard part, because a browser can't pause a program to wait for typing. csharpcode compiles a small `Console` class into every program (`dotnet/Shim/Console.cs`) that forwards to `System.Console` and asks the terminal for anything the browser runtime can't do. When the program needs input, the worker waits on a `SharedArrayBuffer` with `Atomics.wait` until the terminal replies. That needs a cross-origin-isolated page, which the hosted site and the installed app are (the service worker adds the headers).

### Prior art

- [NetWasm](https://github.com/zion-sati/NetWasm) compiles C# to WebAssembly ahead of time. It's great for shipping a finished app, but it can't compile code typed in the browser, so csharpcode uses Roslyn on the Mono WebAssembly runtime instead.
- [Try .NET](https://github.com/dotnet/try) and [SharpLab](https://github.com/ashmind/SharpLab) run Roslyn in or behind the browser for docs and exploring the compiler. [Blazor](https://learn.microsoft.com/aspnet/core/blazor/) provides the WebAssembly runtime itself.
- [Basic.Reference.Assemblies](https://github.com/jaredpar/basic-reference-assemblies) supplies the .NET reference assemblies that Roslyn compiles against, since the browser has no SDK on disk.

## Ways to open it

1. **Install from GitHub Pages (recommended).** Open the site in Chrome or Edge and click the install icon in the address bar. csharpcode then opens from the Start menu or desktop like a normal app, and works offline.
2. **One file.** Download `csharpcode.html` (linked from the Settings & help panel and attached to each CI run). Double-click it to open it in Chrome or Edge, with or without internet. It can compile and run anything, but **programs can't read console input** in this version: a page opened from disk can't be cross-origin isolated, so there's no way to pause for typing. Use the hosted site or the installed app for `Console.ReadLine` and `Console.ReadKey`.

Files are stored per browser *and* per address. The installed app and the single file each have their own separate files.

## Limitations

- Console input needs the hosted site or the installed app (see above).
- **Ctrl+C** stops a program that prints or reads input straight away. A loop that never touches the console can only be stopped by restarting .NET, which takes a few seconds; files are kept.
- One thread: `async`/`await`, `Task.Run`, `Task.Delay` and `Thread.Sleep` work, but `new Thread(...)` and `.Wait()` / `.Result` on an unfinished task throw `PlatformNotSupportedException`. Use `await`.
- No processes, sockets or ASP.NET. `HttpClient` works for sites that allow cross-origin requests.

## Develop

You need Node.js 22 and the [.NET 10 SDK](https://dotnet.microsoft.com/download).

```bash
npm install
npm run build-dotnet     # builds the C# engine (dotnet/) into vendor/dotnet
npm run dev
npm run check            # type-check
npm run build            # dist/ (web + service worker) and dist/csharpcode.html (single file)
npm test                 # end-to-end tests in Chrome for both builds
```

## Deploy

Every push to `main` runs `.github/workflows/deploy.yml`. It builds the C# engine, type-checks, builds, runs the browser tests and publishes `dist/` to GitHub Pages. To turn it on once, go to the repository's **Settings → Pages** and set **Source** to **GitHub Actions**.

## How it fits together

| Part | Where |
| --- | --- |
| C# engine: compile, run, test, interactive C#, NuGet, IntelliSense, backups | `dotnet/*.cs` |
| Console and xUnit stand-ins compiled into every program | `dotnet/Shim/` |
| Worker (starts .NET, files, input, Ctrl+C) | `src/dotnet/worker.ts` |
| Main-thread client | `src/dotnet/client.ts` |
| Editor and IntelliSense | `src/editor/` |
| Terminal shell | `src/terminal/shell.ts` |
| Asset bundling (gzip, single-file embedding) | `vite.config.ts`, `src/lib/assets.ts`, `scripts/build-dotnet.mjs` |
| XAML preview (OpenSilver; parses the open `.xaml` file with `XamlReader.Load`) | `xaml/`, `src/components/CodeEditor.svelte` |
| Service worker and PWA manifest | `scripts/after-build.mjs` |

## License

MIT
