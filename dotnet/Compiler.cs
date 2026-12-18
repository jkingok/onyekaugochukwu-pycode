using System.Collections.Immutable;
using System.Reflection;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;

namespace CSharpCode;

/// <summary>
/// Turns the student's .cs files into a program, the way `dotnet run` does
/// for a .NET 10 console app: implicit usings and nullable warnings on,
/// latest C#, and csharpcode's terminal-aware Console.
/// </summary>
internal static class Compiler
{
    /// <summary>C# 14: what a .NET 10 project uses by default.</summary>
    public const LanguageVersion Language = LanguageVersion.CSharp14;

    public static readonly CSharpParseOptions ParseOptions = new CSharpParseOptions(Language)
        // Lets files start with .NET 10 file-based app directives (#:package, #:property …).
        .WithFeatures([new("FileBasedProgram", "true")]);

    public static readonly CSharpParseOptions ScriptParseOptions = ParseOptions.WithKind(SourceCodeKind.Script);

    /// <summary>The usings a .NET console project adds to every file (ImplicitUsings).</summary>
    public static readonly string[] ImplicitUsings =
    [
        "System", "System.Collections.Generic", "System.IO", "System.Linq", "System.Net.Http", "System.Threading", "System.Threading.Tasks",
    ];

    public const string GlobalUsingsPath = "/csharpcode/GlobalUsings.g.cs";

    public static readonly SyntaxTree GlobalUsings = CSharpSyntaxTree.ParseText(
        string.Concat(ImplicitUsings.Select(u => $"global using global::{u};\n")), ParseOptions, GlobalUsingsPath, Encoding.UTF8);

    public static CSharpCompilationOptions Options(OutputKind kind) => new CSharpCompilationOptions(kind)
        .WithNullableContextOptions(NullableContextOptions.Enable)
        .WithOptimizationLevel(OptimizationLevel.Debug)
        .WithAllowUnsafe(true)
        // The browser runtime is single-threaded, so the compiler must be too.
        .WithConcurrentBuild(false)
        .WithSpecificDiagnosticOptions(new Dictionary<string, ReportDiagnostic>
        {
            // "Missing XML comment" and similar noise don't help learners.
            ["CS1591"] = ReportDiagnostic.Suppress,
            ["CS8019"] = ReportDiagnostic.Suppress,
        });

    /* ---------------- references ---------------- */

    private static ImmutableArray<MetadataReference>? _references;
    private static byte[]? _shimImage;
    private static Assembly? _shimAssembly;

    /// <summary>.NET 10's reference assemblies, plus csharpcode's Console library and any NuGet packages.</summary>
    public static ImmutableArray<MetadataReference> References
    {
        get
        {
            if (_references is null)
            {
                var all = Basic.Reference.Assemblies.Net100.References.All.Cast<MetadataReference>().ToList();
                all.Add(MetadataReference.CreateFromImage(ShimImage, filePath: "csharpcode.Console.dll"));
                _references = all.ToImmutableArray();
            }
            return _references.Value.AddRange(Packages.References);
        }
    }

    public static MetadataReference[] FrameworkReferences => Basic.Reference.Assemblies.Net100.References.All.Cast<MetadataReference>().ToArray();

    /// <summary>The library in Shim/ (Console, and xUnit-style testing), compiled once at startup.</summary>
    public static byte[] ShimImage
    {
        get
        {
            if (_shimImage is null)
            {
                var asm = typeof(Compiler).Assembly;
                var trees = asm.GetManifestResourceNames().Where(n => n.StartsWith("Shim.")).Order().Select(n =>
                {
                    using var stream = asm.GetManifestResourceStream(n)!;
                    return CSharpSyntaxTree.ParseText(new StreamReader(stream).ReadToEnd(), ParseOptions, n["Shim.".Length..]);
                }).ToList();
                var comp = CSharpCompilation.Create("csharpcode.Console", trees, FrameworkReferences,
                    Options(OutputKind.DynamicallyLinkedLibrary).WithOptimizationLevel(OptimizationLevel.Release));
                using var ms = new MemoryStream();
                var result = comp.Emit(ms);
                if (!result.Success)
                    throw new InvalidOperationException("csharpcode's Console didn't compile:\n" + string.Join("\n", result.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));
                _shimImage = ms.ToArray();
            }
            return _shimImage;
        }
    }

    /// <summary>The loaded Console library, wired to the terminal.</summary>
    public static Assembly ShimAssembly
    {
        get
        {
            if (_shimAssembly is null)
            {
                _shimAssembly = Assembly.Load(ShimImage);
                var console = _shimAssembly.GetType("Console")!;
                console.GetField("HostRequest")!.SetValue(null, new Func<string, string?, string?>((kind, arg) => Host.RequestChecked(kind, arg)));
                console.GetField("HostKeyAvailable")!.SetValue(null, new Func<bool>(() => Host.KeyAvailable()));
            }
            return _shimAssembly;
        }
    }

    public static void ResetShim() => ShimAssembly.GetType("Console")!.GetMethod("HostReset")!.Invoke(null, null);

    /* ---------------- which files make up a program ---------------- */

    private static readonly Dictionary<string, (DateTime Time, bool TopLevel)> _topLevelCache = new();

    /// <summary>True if a file has top-level statements, i.e. it is a program's starting point.</summary>
    public static bool HasTopLevelStatements(string path, string? text = null)
    {
        DateTime time = text is null ? File.GetLastWriteTimeUtc(path) : DateTime.MinValue;
        if (text is null && _topLevelCache.TryGetValue(path, out var c) && c.Time == time) return c.TopLevel;
        text ??= File.ReadAllText(path);
        var root = (CompilationUnitSyntax)CSharpSyntaxTree.ParseText(text, ParseOptions).GetRoot();
        var result = root.Members.Any(m => m is GlobalStatementSyntax);
        if (time != DateTime.MinValue) _topLevelCache[path] = (time, result);
        return result;
    }

    private static bool IsBuildFolder(string name) => name is "bin" or "obj" or ".git" or "node_modules" || name.StartsWith('.');

    /// <summary>
    /// The files compiled together with <paramref name="path"/>: the file itself and the
    /// other .cs files in its folder that don't have top-level statements (classes, records…).
    /// </summary>
    public static List<string> FilesFor(string path)
    {
        var dir = Path.GetDirectoryName(path)!;
        var files = new List<string> { path };
        foreach (var f in Directory.EnumerateFiles(dir, "*.cs").Order(StringComparer.Ordinal))
        {
            if (f == path) continue;
            try
            {
                if (!HasTopLevelStatements(f)) files.Add(f);
            }
            catch (IOException) { }
        }
        return files;
    }

    /// <summary>Every .cs file in a folder and its subfolders (like a project), skipping bin/ and obj/.</summary>
    public static List<string> ProjectFiles(string dir)
    {
        var files = new List<string>();
        void Walk(string d)
        {
            foreach (var f in Directory.EnumerateFiles(d, "*.cs").Order(StringComparer.Ordinal)) files.Add(f);
            foreach (var sub in Directory.EnumerateDirectories(d).Order(StringComparer.Ordinal))
                if (!IsBuildFolder(Path.GetFileName(sub))) Walk(sub);
        }
        Walk(dir);
        return files;
    }

    public static SyntaxTree Parse(string path, string? text = null) =>
        CSharpSyntaxTree.ParseText(SourceText.From(text ?? File.ReadAllText(path), Encoding.UTF8), ParseOptions, path);

    public static CSharpCompilation Create(string name, IEnumerable<SyntaxTree> trees, OutputKind kind = OutputKind.ConsoleApplication) =>
        CSharpCompilation.Create(name, trees.Append(GlobalUsings), References, Options(kind));

    /* ---------------- messages ---------------- */

    public static string Relative(string path, string cwd)
    {
        if (path.StartsWith(cwd + "/")) return path[(cwd.Length + 1)..];
        if (path.StartsWith("/workspace/")) return "~/" + path["/workspace/".Length..];
        return path;
    }

    /// <summary>A diagnostic the way the .NET command line prints it: file(line,col): error CS0103: …</summary>
    public static string Format(Diagnostic d, string cwd)
    {
        var where = "";
        if (d.Location.IsInSource)
        {
            var span = d.Location.GetLineSpan();
            where = $"{Relative(span.Path, cwd)}({span.StartLinePosition.Line + 1},{span.StartLinePosition.Character + 1}): ";
        }
        var sev = d.Severity switch { DiagnosticSeverity.Error => "error", DiagnosticSeverity.Warning => "warning", _ => "info" };
        return $"{where}{sev} {d.Id}: {d.GetMessage()}";
    }
}
