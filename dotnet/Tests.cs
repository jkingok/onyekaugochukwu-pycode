using System.Diagnostics;
using System.Reflection;
using Microsoft.CodeAnalysis;

namespace CSharpCode;

/// <summary>`dotnet test`: finds [Fact] and [Theory] methods (xUnit style) and runs them.</summary>
internal static class Tests
{
    private const string Red = "\u001b[31m", Green = "\u001b[32m", Yellow = "\u001b[33m", Dim = "\u001b[2m", Reset = "\u001b[0m";

    public static async Task<int> Run(string dir, string? filter, string cwd)
    {
        Runner.UseTerminal();
        try
        {
            Directory.SetCurrentDirectory(cwd);
            // A test project is a library: files with top-level statements are left out.
            var files = Compiler.ProjectFiles(dir).Where(f => !Compiler.HasTopLevelStatements(f)).ToList();
            if (files.Count == 0)
            {
                Runner.Err.WriteLine($"{Red}No test files in {Compiler.Relative(dir, cwd)}.{Reset}");
                return 1;
            }
            if (!await Packages.EnsureDirectives(files, Runner.Err)) return 1;
            var compilation = Compiler.Create($"tests-{Guid.NewGuid():N}", files.Select(f => Compiler.Parse(f)), OutputKind.DynamicallyLinkedLibrary);
            using var pe = new MemoryStream();
            using var pdb = new MemoryStream();
            var result = compilation.Emit(pe, pdb, options: new Microsoft.CodeAnalysis.Emit.EmitOptions(debugInformationFormat: Microsoft.CodeAnalysis.Emit.DebugInformationFormat.PortablePdb));
            if (!result.Success)
            {
                foreach (var d in result.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)) Runner.Err.WriteLine(Red + Compiler.Format(d, cwd) + Reset);
                Runner.Err.WriteLine($"{Red}Build failed.{Reset}");
                return 1;
            }
            var asm = Assembly.Load(pe.ToArray(), pdb.ToArray());

            var tests = new List<(MethodInfo Method, Attribute Attr)>();
            foreach (var type in asm.GetTypes().Where(t => t.IsClass && !t.IsAbstract || t.IsAbstract && t.IsSealed).OrderBy(t => t.FullName))
                foreach (var m in type.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly).OrderBy(m => m.MetadataToken))
                {
                    var attr = m.GetCustomAttributes().FirstOrDefault(a => a.GetType().Name is "FactAttribute" or "TheoryAttribute");
                    if (attr != null && (filter is null || $"{type.FullName}.{m.Name}".Contains(filter, StringComparison.OrdinalIgnoreCase))) tests.Add((m, attr));
                }
            if (tests.Count == 0)
            {
                Runner.Out.WriteLine($"{Yellow}No tests found.{Reset} Mark test methods with [Fact] (add `using Xunit;`).");
                return 1;
            }

            Runner.Out.WriteLine($"Running {tests.Count} test method{(tests.Count == 1 ? "" : "s")} in {Compiler.Relative(dir, cwd)}…");
            int passed = 0, failed = 0, skipped = 0;
            var clock = Stopwatch.StartNew();
            Runner.Running = true;
            try
            {
                foreach (var (method, attr) in tests)
                {
                    var name = $"{method.DeclaringType!.Name}.{method.Name}";
                    var skip = attr.GetType().GetProperty("Skip")?.GetValue(attr) as string;
                    if (!string.IsNullOrEmpty(skip))
                    {
                        skipped++;
                        Runner.Out.WriteLine($"  {Yellow}-{Reset} {name} {Dim}(skipped: {skip}){Reset}");
                        continue;
                    }
                    var cases = attr.GetType().Name == "TheoryAttribute"
                        ? method.GetCustomAttributes().Where(a => a.GetType().Name == "InlineDataAttribute").Select(a => (object?[])a.GetType().GetProperty("Data")!.GetValue(a)!).ToList()
                        : [Array.Empty<object?>()];
                    foreach (var args in cases)
                    {
                        var label = cases.Count > 1 || args.Length > 0 ? $"{name}({string.Join(", ", args.Select(Show))})" : name;
                        try
                        {
                            var instance = method.IsStatic ? null : Activator.CreateInstance(method.DeclaringType!);
                            var r = method.Invoke(instance, args.Length == 0 ? null : Convert(method, args));
                            if (r is Task t) await t;
                            (instance as IDisposable)?.Dispose();
                            passed++;
                            Runner.Out.WriteLine($"  {Green}✓{Reset} {label}");
                        }
                        catch (Exception e)
                        {
                            var ex = e is TargetInvocationException { InnerException: { } inner } ? inner : e;
                            if (ex is OperationCanceledException && ex.Message.StartsWith("Stopped with Ctrl+C")) throw ex;
                            failed++;
                            Runner.Out.WriteLine($"  {Red}✗ {label}{Reset}");
                            var message = ex.GetType().Name == "XunitException" ? ex.Message : $"{ex.GetType().FullName}: {ex.Message}";
                            foreach (var line in message.Split('\n')) Runner.Out.WriteLine($"      {Red}{line}{Reset}");
                            var at = ex.StackTrace?.Split('\n').FirstOrDefault(l => l.Contains(" in /"))?.Trim();
                            if (at != null) Runner.Out.WriteLine($"      {Dim}{at}{Reset}");
                        }
                    }
                }
            }
            finally
            {
                Runner.Running = false;
            }
            var summary = $"Failed: {failed}, Passed: {passed}, Skipped: {skipped}, Total: {passed + failed + skipped}, Duration: {clock.ElapsedMilliseconds} ms";
            Runner.Out.WriteLine(failed == 0 ? $"\n{Green}Passed!{Reset}  - {summary}" : $"\n{Red}Failed!{Reset}  - {summary}");
            return failed == 0 ? 0 : 1;
        }
        catch (OperationCanceledException e) when (e.Message.StartsWith("Stopped with Ctrl+C"))
        {
            return 130;
        }
        finally
        {
            Runner.Out.Flush();
            Runner.Err.Flush();
        }
    }

    private static string Show(object? v) => v switch
    {
        null => "null",
        string s => $"\"{s}\"",
        Array a => "[" + string.Join(", ", a.Cast<object?>().Select(Show)) + "]",
        _ => v.ToString() ?? "",
    };

    /// <summary>InlineData values converted to the parameter types (e.g. int → double).</summary>
    private static object?[] Convert(MethodInfo m, object?[] args)
    {
        var ps = m.GetParameters();
        var result = new object?[ps.Length];
        for (int i = 0; i < ps.Length; i++)
        {
            var v = i < args.Length ? args[i] : ps[i].HasDefaultValue ? ps[i].DefaultValue : null;
            var t = Nullable.GetUnderlyingType(ps[i].ParameterType) ?? ps[i].ParameterType;
            if (v != null && !t.IsInstanceOfType(v) && v is IConvertible && typeof(IConvertible).IsAssignableFrom(t))
                v = System.Convert.ChangeType(v, t, System.Globalization.CultureInfo.InvariantCulture);
            result[i] = v;
        }
        return result;
    }
}
