using System.Reflection;
using System.Runtime.InteropServices;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Scripting.Hosting;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Scripting.Hosting;

namespace CSharpCode;

/// <summary>
/// Interactive C# (`csharp` in the terminal), like the C# Interactive window.
/// Each line is compiled as a C# script submission that can see the variables
/// and methods of the ones before it. (Roslyn's scripting API wants .NET's own
/// files on disk, which the browser doesn't have, so this drives the compiler's
/// script support directly.)
/// </summary>
internal static class Repl
{
    private static CSharpCompilation? _previous;
    private static object?[] _submissions = new object?[16];
    private static int _count;
    private static string _buffer = "";

    private static readonly CSharpCompilationOptions ScriptOptions = Compiler.Options(OutputKind.DynamicallyLinkedLibrary)
        .WithUsings(Compiler.ImplicitUsings)
        .WithNullableContextOptions(NullableContextOptions.Disable);

    private static void Reset()
    {
        _previous = null;
        _submissions = new object?[16];
        _count = 0;
    }

    public static string Start()
    {
        Reset();
        _buffer = "";
        return $"C# interactive ({RuntimeInformation.FrameworkDescription}). Type C# and press Enter; leave out the final ; to see a value.\n" +
               "#help for help, #reset to start over, exit (or Ctrl+D) to leave.";
    }

    /// <summary>Takes one line. Returns "more" if the statement isn't finished, "exit" to leave, otherwise "done".</summary>
    public static async Task<string> Push(string line)
    {
        Runner.UseTerminal();
        var trimmed = line.Trim();
        if (_buffer.Length == 0)
        {
            switch (trimmed)
            {
                case "exit" or "exit()" or "quit" or "#exit" or "#q":
                    return "exit";
                case "#reset":
                    Reset();
                    Runner.Out.WriteLine("Starting over: all variables were cleared.");
                    Runner.Out.Flush();
                    return "done";
                case "#help" or "help":
                    Runner.Out.WriteLine("""
                        Type any C# statement or expression and press Enter.
                          var x = 5;             make a variable
                          x * 2                  no ; at the end: shows the value (10)
                          Console.WriteLine(x);  print
                          int Sq(int n) => n*n;  make a method, then call Sq(4)
                        Unfinished statements (an open { or parenthesis) continue on the next line (*).
                        #reset clears every variable; exit or Ctrl+D leaves.
                        """);
                    Runner.Out.Flush();
                    return "done";
                case "":
                    return "done";
            }
        }
        _buffer += line + "\n";
        var tree = CSharpSyntaxTree.ParseText(_buffer, Compiler.ScriptParseOptions);
        if (!SyntaxFactory.IsCompleteSubmission(tree)) return "more";
        _buffer = "";
        try
        {
            await Submit(tree);
        }
        catch (OperationCanceledException e) when (e.Message.StartsWith("Stopped with Ctrl+C"))
        {
            Runner.Err.WriteLine("\u001b[31mStopped.\u001b[0m");
        }
        catch (Exception e)
        {
            var ex = e is TargetInvocationException { InnerException: { } inner } ? inner : e;
            Runner.Err.WriteLine($"\u001b[31m{Runner.Clean(ex)}\u001b[0m");
        }
        finally
        {
            Runner.Running = false;
            Runner.Out.Write("\u001b[0m");
            Runner.Out.Flush();
            Runner.Err.Flush();
        }
        return "done";
    }

    private static async Task Submit(SyntaxTree tree)
    {
        var name = $"Submission{_count + 1}-{Guid.NewGuid():N}";
        var compilation = CSharpCompilation.CreateScriptCompilation(name, tree, Compiler.References, ScriptOptions, _previous);
        using var pe = new MemoryStream();
        var result = compilation.Emit(pe);
        if (!result.Success)
        {
            foreach (var d in result.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error))
            {
                var pos = d.Location.GetLineSpan().StartLinePosition;
                Runner.Err.WriteLine($"\u001b[31m({pos.Line + 1},{pos.Character + 1}): error {d.Id}: {d.GetMessage()}\u001b[0m");
            }
            return;
        }

        // Each submission stores itself in its slot of an array they all share (slot 0 is for a host object).
        _count++;
        if (_submissions.Length <= _count + 1)
        {
            var bigger = new object?[_submissions.Length * 2];
            Array.Copy(_submissions, bigger, _submissions.Length);
            _submissions = bigger;
        }
        _previous = compilation;

        var asm = Assembly.Load(pe.ToArray());
        Runner.Register(asm);
        var entry = compilation.GetEntryPoint(default) ?? throw new InvalidOperationException("No entry point.");
        var type = asm.GetType(entry.ContainingType.MetadataName, throwOnError: true)!;
        var factory = type.GetMethod(entry.MetadataName, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)!;

        Compiler.ResetShim();
        Runner.In.Reset();
        Runner.Running = true;
        var task = (Task<object>)factory.Invoke(null, [_submissions])!;
        var value = await task;
        Runner.Running = false;

        if (EndsWithExpression(tree, compilation))
            Runner.Out.WriteLine(CSharpObjectFormatter.Instance.FormatObject(value, new PrintOptions { MaximumOutputLength = 4000 }));
    }

    /// <summary>True when the submission ends with an expression with no semicolon, of a type that has a value.</summary>
    private static bool EndsWithExpression(SyntaxTree tree, CSharpCompilation compilation)
    {
        var last = ((CompilationUnitSyntax)tree.GetRoot()).Members.LastOrDefault();
        if (last is not GlobalStatementSyntax { Statement: ExpressionStatementSyntax es } || !es.SemicolonToken.IsMissing) return false;
        var type = compilation.GetSemanticModel(tree).GetTypeInfo(es.Expression).Type;
        return type is not null && type.SpecialType != SpecialType.System_Void;
    }

    /// <summary>Clears the partly typed statement (Ctrl+C at a * prompt).</summary>
    public static void Cancel() => _buffer = "";
}
