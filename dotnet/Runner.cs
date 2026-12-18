using System.Diagnostics;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;

namespace CSharpCode;

/// <summary>Builds and runs programs: `dotnet run`, `dotnet build`, F5.</summary>
internal static class Runner
{
    public static readonly HostWriter Out = new(false);
    public static readonly HostWriter Err = new(true);
    public static readonly HostReader In = new();

    /// <summary>True while a student's program is running (so Ctrl+C can stop it).</summary>
    public static bool Running { get; set; }

    private static readonly Dictionary<string, Assembly> _loaded = new(StringComparer.OrdinalIgnoreCase);
    private static int _builds;

    static Runner()
    {
        // Programs are loaded from bytes, so tell .NET where their references are.
        AppDomain.CurrentDomain.AssemblyResolve += (_, e) =>
        {
            var name = new AssemblyName(e.Name);
            if (name.Name == "csharpcode.Console") return Compiler.ShimAssembly;
            if (name.Name != null && _loaded.TryGetValue(name.Name, out var a)) return a;
            var p = Packages.Resolve(name);
            if (p != null && name.Name != null) _loaded[name.Name] = p;
            return p;
        };
    }

    /// <summary>Lets later programs (e.g. interactive C# submissions) refer to an assembly loaded from bytes.</summary>
    public static void Register(Assembly a)
    {
        if (a.GetName().Name is { } n) _loaded[n] = a;
    }

    public static void UseTerminal()
    {
        Console.SetOut(Out);
        Console.SetError(Err);
        Console.SetIn(In);
    }

    private const string Red = "\u001b[31m", Yellow = "\u001b[33m", Reset = "\u001b[0m";

    /// <summary>
    /// Compiles the files; prints errors and warnings like the .NET CLI.
    /// Returns the program's bytes, or null if it has errors.
    /// </summary>
    public static async Task<(byte[] Pe, byte[] Pdb)?> Build(List<string> files, string cwd, bool quietWarnings)
    {
        if (!await Packages.EnsureDirectives(files, Err)) return null;
        var trees = files.Select(f => Compiler.Parse(f)).ToList();
        var name = Path.GetFileNameWithoutExtension(files[0]);
        var compilation = Compiler.Create($"{name}-{++_builds}", trees);
        var mains = trees.Count(t => ((Microsoft.CodeAnalysis.CSharp.Syntax.CompilationUnitSyntax)t.GetRoot()).Members.Any(m => m is Microsoft.CodeAnalysis.CSharp.Syntax.GlobalStatementSyntax));
        using var pe = new MemoryStream();
        using var pdb = new MemoryStream();
        var result = compilation.Emit(pe, pdb, options: new EmitOptions(debugInformationFormat: DebugInformationFormat.PortablePdb));
        var diags = result.Diagnostics.Where(d => d.Severity >= DiagnosticSeverity.Warning && !d.IsSuppressed)
            .OrderBy(d => d.Severity == DiagnosticSeverity.Error ? 0 : 1)
            .ThenBy(d => d.Location.SourceTree?.FilePath)
            .ThenBy(d => d.Location.SourceSpan.Start)
            .ToList();
        var errors = diags.Where(d => d.Severity == DiagnosticSeverity.Error).ToList();
        foreach (var d in errors) Err.WriteLine(Red + Compiler.Format(d, cwd) + Reset);
        if (errors.Count == 0 && !quietWarnings)
            foreach (var d in diags) Out.WriteLine(Yellow + Compiler.Format(d, cwd) + Reset);
        if (!result.Success)
        {
            if (errors.Any(e => e.Id == "CS5001") && mains == 0)
                Err.WriteLine($"{Red}There's nothing to run: add top-level statements or a static Main method.{Reset}");
            Err.WriteLine($"{Red}Build failed with {errors.Count} error{(errors.Count == 1 ? "" : "s")}.{Reset}");
            return null;
        }
        return (pe.ToArray(), pdb.ToArray());
    }

    /// <summary>Builds and runs a program. Returns its exit code.</summary>
    public static async Task<int> Run(List<string> files, string[] args, string cwd)
    {
        UseTerminal();
        try
        {
            Directory.SetCurrentDirectory(cwd);
            var built = await Build(files, cwd, quietWarnings: true);
            if (built is null) return 1;
            return await Execute(built.Value.Pe, built.Value.Pdb, args);
        }
        finally
        {
            Out.Flush();
            Err.Flush();
        }
    }

    public static async Task<int> Execute(byte[] pe, byte[] pdb, string[] args)
    {
        var asm = Assembly.Load(pe, pdb);
        _pdbs[asm] = MetadataReaderProvider.FromPortablePdbImage(System.Collections.Immutable.ImmutableArray.Create(pdb)).GetMetadataReader();
        var entry = asm.EntryPoint ?? throw new InvalidOperationException("The program has no Main method.");
        // For an async Main the compiler adds a <Main> wrapper that blocks on the task,
        // which the browser can't do. Call the async method and await it instead.
        if (entry.Name == "<Main>" && entry.DeclaringType is { } host)
        {
            var paramTypes = entry.GetParameters().Select(p => p.ParameterType).ToArray();
            var real = host.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)
                .FirstOrDefault(m => m.Name is "<Main>$" or "Main" && typeof(Task).IsAssignableFrom(m.ReturnType) &&
                                     m.GetParameters().Select(p => p.ParameterType).SequenceEqual(paramTypes));
            if (real is not null) entry = real;
        }
        Compiler.ResetShim();
        In.Reset();
        Running = true;
        try
        {
            var result = entry.Invoke(null, entry.GetParameters().Length == 0 ? null : [args]);
            if (result is Task task)
            {
                await task;
                result = task.GetType().IsGenericType ? task.GetType().GetProperty("Result")!.GetValue(task) : null;
            }
            return result is int code ? code : 0;
        }
        catch (Exception e)
        {
            var ex = e is TargetInvocationException { InnerException: { } inner } ? inner : e;
            Out.Flush();
            if (ex is OperationCanceledException && ex.Message.StartsWith("Stopped with Ctrl+C")) return 130;
            Err.WriteLine($"{Red}Unhandled exception. {Clean(ex)}{Reset}");
            return 1;
        }
        finally
        {
            Running = false;
            Out.Write("\u001b[0m\u001b[?25h");
            Out.Flush();
            Err.Flush();
        }
    }

    private static readonly Dictionary<Assembly, MetadataReader> _pdbs = [];

    /// <summary>The exception as .NET prints it, without csharpcode's own frames.</summary>
    public static string Clean(Exception ex)
    {
        var lines = WithLineNumbers(ex, ex.ToString().Split('\n'));
        return string.Join('\n', lines.Where(l =>
            !l.Contains("System.RuntimeMethodHandle.InvokeMethod") &&
            !l.Contains("System.Reflection.") &&
            !l.Contains(" CSharpCode.") &&
            !l.Contains("Microsoft.CodeAnalysis.Scripting") &&
            !l.Contains("End of inner exception stack trace"))).TrimEnd();
    }

    /// <summary>
    /// The browser runtime leaves file names and line numbers out of stack traces,
    /// so add them from the program's debug info, like `dotnet run` shows them.
    /// </summary>
    private static string[] WithLineNumbers(Exception ex, string[] lines)
    {
        try
        {
            // ToString() lists the innermost exception's frames first, then its outer ones.
            var chain = new List<Exception>();
            for (Exception? e = ex; e is not null; e = e.InnerException) chain.Add(e);
            chain.Reverse();
            var cursor = 0;
            foreach (var e in chain)
            {
                foreach (var frame in new StackTrace(e, false).GetFrames())
                {
                    var method = frame.GetMethod();
                    if (method is null) continue;
                    var i = Array.FindIndex(lines, cursor, l => l.TrimStart().StartsWith("at ") && l.Contains(method.Name));
                    if (i < 0) continue;
                    cursor = i + 1;
                    if (!lines[i].Contains(":line ") && Where(frame) is { } where) lines[i] = lines[i].TrimEnd('\r') + where;
                }
            }
        }
        catch
        {
            // Without line numbers, then.
        }
        return lines;
    }

    private static string? Where(StackFrame frame)
    {
        var method = frame.GetMethod();
        var offset = frame.GetILOffset();
        if (method is null || offset < 0 || !_pdbs.TryGetValue(method.Module.Assembly, out var pdb)) return null;
        var info = pdb.GetMethodDebugInformation(MetadataTokens.MethodDebugInformationHandle(method.MetadataToken & 0xFFFFFF));
        SequencePoint? best = null;
        foreach (var sp in info.GetSequencePoints())
        {
            if (sp.IsHidden) continue;
            if (sp.Offset > offset) break;
            best = sp;
        }
        if (best is not { } point) return null;
        var file = pdb.GetString(pdb.GetDocument(point.Document).Name);
        return $" in {Compiler.Relative(file, "/workspace")}:line {point.StartLine}";
    }
}
