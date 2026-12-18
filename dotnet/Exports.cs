using System.Runtime.InteropServices;
using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace CSharpCode;

/// <summary>What the worker (src/dotnet/worker.ts) can call. Results are JSON strings.</summary>
public static partial class Exports
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private static string J(object? value) => JsonSerializer.Serialize(value, Json);

    [JSExport]
    public static async Task<string> Init()
    {
        Runner.UseTerminal();
        _ = Compiler.References;
        _ = Compiler.ShimAssembly;
        // Warm the compiler up, so the first F5 is quick.
        var warm = Compiler.Create("warmup", [CSharpSyntaxTree.ParseText("Console.WriteLine(\"hi\");", Compiler.ParseOptions)]);
        using (var ms = new MemoryStream()) warm.Emit(ms);
        await Task.Yield();
        return J(new
        {
            dotnet = RuntimeInformation.FrameworkDescription.Replace(".NET ", ""),
            csharp = LanguageVersionFacts.ToDisplayString(Compiler.Language),
            roslyn = typeof(CSharpCompilation).Assembly.GetName().Version?.ToString(3),
        });
    }

    /* ---------------- running ---------------- */

    private static List<string>? Files(string mode, string target)
    {
        if (mode == "file") return Compiler.FilesFor(target);
        var files = Compiler.ProjectFiles(target);
        if (files.Count == 0)
        {
            Runner.Err.WriteLine($"\u001b[31mThere are no .cs files in {Compiler.Relative(target, "/workspace")}. Run a file with: dotnet run file.cs\u001b[0m");
            Runner.Err.Flush();
            return null;
        }
        return files;
    }

    /// <summary>dotnet run: mode "file" runs one file (plus its folder's class files); "project" a whole folder.</summary>
    [JSExport]
    public static async Task<int> Run(string mode, string target, string argsJson, string cwd)
    {
        Runner.UseTerminal();
        var files = Files(mode, target);
        if (files is null) return 1;
        var args = JsonSerializer.Deserialize<string[]>(argsJson) ?? [];
        return await Runner.Run(files, args, cwd);
    }

    /// <summary>dotnet build: compiles and lists every error and warning.</summary>
    [JSExport]
    public static async Task<int> Build(string mode, string target, string cwd)
    {
        Runner.UseTerminal();
        try
        {
            var files = Files(mode, target);
            if (files is null) return 1;
            var ok = await Runner.Build(files, cwd, quietWarnings: false) is not null;
            if (ok) Runner.Out.WriteLine($"\u001b[32mBuild succeeded\u001b[0m ({files.Count} file{(files.Count == 1 ? "" : "s")}).");
            return ok ? 0 : 1;
        }
        finally
        {
            Runner.Out.Flush();
            Runner.Err.Flush();
        }
    }

    /// <summary>dotnet test: runs the [Fact]/[Theory] tests in a folder.</summary>
    [JSExport]
    public static Task<int> Test(string dir, string? filter, string cwd) => Tests.Run(dir, string.IsNullOrEmpty(filter) ? null : filter, cwd);

    [JSExport] public static string ReplStart() => Repl.Start();
    [JSExport] public static Task<string> ReplPush(string line) => Repl.Push(line);
    [JSExport] public static void ReplCancel() => Repl.Cancel();

    /* ---------------- packages ---------------- */

    [JSExport]
    public static async Task<int> Package(string command, string argsJson)
    {
        Runner.UseTerminal();
        var args = JsonSerializer.Deserialize<string[]>(argsJson) ?? [];
        try
        {
            switch (command)
            {
                case "add":
                {
                    var id = args.FirstOrDefault(a => !a.StartsWith('-'));
                    if (id is null)
                    {
                        Runner.Err.WriteLine("Usage: dotnet add package <name> [--version <version>]");
                        return 1;
                    }
                    var vi = Array.FindIndex(args, a => a is "--version" or "-v");
                    var version = vi >= 0 && vi + 1 < args.Length ? args[vi + 1] : null;
                    if (id.Contains('@')) (id, version) = (id.Split('@')[0], id.Split('@')[1]);
                    Runner.Out.WriteLine($"Adding package {id}{(version is null ? "" : " " + version)} from nuget.org…");
                    Runner.Out.Flush();
                    if (!await Packages.Add(id, version, explicitly: true, Runner.Err)) return 1;
                    var p = Packages.List.First(x => x.Id.Equals(id, StringComparison.OrdinalIgnoreCase));
                    Runner.Out.WriteLine($"\u001b[32mAdded {p.Id} {p.Version}.\u001b[0m Every program can now use it (add the right using at the top of your file).");
                    return 0;
                }
                case "remove":
                {
                    var id = args.FirstOrDefault();
                    if (id is null || !Packages.Remove(id))
                    {
                        Runner.Err.WriteLine(id is null ? "Usage: dotnet remove package <name>" : $"{id} isn't installed.");
                        return 1;
                    }
                    Runner.Out.WriteLine($"Removed {id}.");
                    return 0;
                }
                case "list":
                {
                    if (Packages.List.Count == 0)
                    {
                        Runner.Out.WriteLine("No packages yet. Everything in .NET's standard library is ready to use.");
                        Runner.Out.WriteLine("Add one from nuget.org (needs internet once):  dotnet add package Humanizer");
                        return 0;
                    }
                    var w = Math.Max(24, Packages.List.Max(p => p.Id.Length));
                    Runner.Out.WriteLine($"{"Package".PadRight(w)} {"Version",-12} Added");
                    Runner.Out.WriteLine($"{new string('-', w)} {new string('-', 12)} {new string('-', 14)}");
                    foreach (var p in Packages.List.OrderBy(p => p.Id, StringComparer.OrdinalIgnoreCase))
                        Runner.Out.WriteLine($"{p.Id.PadRight(w)} {p.Version,-12} {(p.Explicit ? "by you" : "as a dependency")}");
                    return 0;
                }
            }
            Runner.Err.WriteLine($"Unknown package command {command}.");
            return 1;
        }
        finally
        {
            Runner.Out.Flush();
            Runner.Err.Flush();
        }
    }

    /* ---------------- IntelliSense ---------------- */

    /// <summary>Runs IntelliSense once on a scratch file, so the first real suggestions come quickly.</summary>
    [JSExport]
    public static async Task Warm()
    {
        const string path = "/csharpcode/Warm.cs", src = "var list = new List<int>();\nlist.Add(1);\nConsole.WriteLine(list.Count);\n";
        await IntelliSense.Diagnostics(path, src);
        await IntelliSense.Complete(path, src, 2, 5);
        await IntelliSense.Hover(path, src, 2, 6);
    }

    [JSExport] public static async Task<string> Complete(string path, string source, int line, int column) => J(await IntelliSense.Complete(path, source, line, column));
    [JSExport] public static async Task<string> CompletionDoc(int index) => J(await IntelliSense.CompletionDoc(index));
    [JSExport] public static async Task<string> Hover(string path, string source, int line, int column) => J(await IntelliSense.Hover(path, source, line, column));
    [JSExport] public static async Task<string> Signatures(string path, string source, int line, int column) => J(await IntelliSense.Signatures(path, source, line, column));
    [JSExport] public static async Task<string> Definition(string path, string source, int line, int column) => J(await IntelliSense.Definition(path, source, line, column));
    [JSExport] public static async Task<string> Diagnostics(string path, string source) => J(await IntelliSense.Diagnostics(path, source));
    [JSExport] public static Task<string> Format(string path, string source) => IntelliSense.Format(path, source);

    /* ---------------- backups ---------------- */

    [JSExport] public static byte[] ExportZip(string state) => Backup.Export(state);
    [JSExport] public static string RestoreZip(byte[] data) => Backup.Restore(data);
}
