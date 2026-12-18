using System.Collections.Immutable;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Completion;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.Formatting;
using Microsoft.CodeAnalysis.Host.Mef;
using Microsoft.CodeAnalysis.QuickInfo;
using Microsoft.CodeAnalysis.Tags;
using Microsoft.CodeAnalysis.Text;

namespace CSharpCode;

/// <summary>
/// The editor's IntelliSense, from Roslyn's own IDE services (the ones VS Code's
/// C# extension uses): completions, hover, signature help, go to definition,
/// live errors and formatting. The open file is analysed together with the
/// files it would be compiled with (see Compiler.FilesFor).
/// </summary>
internal static class IntelliSense
{
    private static AdhocWorkspace? _workspace;
    private static ProjectId? _project;
    private static string? _projectDir;
    private static int _referenceCount;
    private static readonly Dictionary<string, (DocumentId Id, DateTime Time)> _docs = new();

    private static AdhocWorkspace Workspace => _workspace ??= new AdhocWorkspace(MefHostServices.Create(MefHostServices.DefaultAssemblies));

    /// <summary>The Roslyn document for the open file, with its current (unsaved) text.</summary>
    private static Document Sync(string path, string source)
    {
        var ws = Workspace;
        var refs = Compiler.References;
        var dir = Path.GetDirectoryName(path)!;
        if (_project is null || _projectDir != dir || _referenceCount != refs.Length)
        {
            if (_project != null) ws.ClearSolution();
            _docs.Clear();
            var info = ProjectInfo.Create(ProjectId.CreateNewId(), VersionStamp.Create(), "csharpcode", "csharpcode", LanguageNames.CSharp,
                compilationOptions: Compiler.Options(OutputKind.ConsoleApplication),
                parseOptions: Compiler.ParseOptions,
                metadataReferences: refs);
            _project = ws.AddProject(info).Id;
            ws.AddDocument(DocumentInfo.Create(DocumentId.CreateNewId(_project), "GlobalUsings.g.cs",
                loader: TextLoader.From(TextAndVersion.Create(Compiler.GlobalUsings.GetText(), VersionStamp.Create())), filePath: Compiler.GlobalUsingsPath));
            _projectDir = dir;
            _referenceCount = refs.Length;
        }

        List<string> files;
        try
        {
            files = Directory.Exists(dir) ? Compiler.FilesFor(path) : [path];
        }
        catch (IOException)
        {
            files = [path];
        }
        if (!files.Contains(path)) files.Insert(0, path);

        var solution = ws.CurrentSolution;
        // Files that left the folder (or gained top-level statements).
        foreach (var gone in _docs.Keys.Where(k => !files.Contains(k)).ToList())
        {
            solution = solution.RemoveDocument(_docs[gone].Id);
            _docs.Remove(gone);
        }
        foreach (var f in files)
        {
            var isOpen = f == path;
            var time = isOpen ? DateTime.MaxValue : SafeTime(f);
            if (_docs.TryGetValue(f, out var d))
            {
                if (isOpen)
                {
                    solution = solution.WithDocumentText(d.Id, SourceText.From(source, Encoding.UTF8));
                    _docs[f] = (d.Id, DateTime.MaxValue);
                }
                else if (d.Time != time)
                {
                    solution = solution.WithDocumentText(d.Id, SourceText.From(SafeRead(f), Encoding.UTF8));
                    _docs[f] = (d.Id, time);
                }
            }
            else
            {
                var id = DocumentId.CreateNewId(_project!);
                var text = isOpen ? source : SafeRead(f);
                solution = solution.AddDocument(DocumentInfo.Create(id, Path.GetFileName(f),
                    loader: TextLoader.From(TextAndVersion.Create(SourceText.From(text, Encoding.UTF8), VersionStamp.Create())), filePath: f));
                _docs[f] = (id, time);
            }
        }
        ws.TryApplyChanges(solution);
        return ws.CurrentSolution.GetDocument(_docs[path].Id)!;
    }

    private static DateTime SafeTime(string f)
    {
        try { return File.GetLastWriteTimeUtc(f); } catch (IOException) { return DateTime.MinValue; }
    }

    private static string SafeRead(string f)
    {
        try { return File.ReadAllText(f); } catch (IOException) { return ""; }
    }

    private static int Offset(SourceText text, int line, int column)
    {
        line = Math.Clamp(line - 1, 0, text.Lines.Count - 1);
        var l = text.Lines[line];
        return Math.Min(l.Start + Math.Max(0, column), l.End);
    }

    private static object Pos(SourceText text, int offset)
    {
        var p = text.Lines.GetLinePosition(offset);
        return new { line = p.Line + 1, column = p.Character + 1 };
    }

    /* ---------------- completions ---------------- */

    private static Document? _completionDoc;
    private static ImmutableArray<CompletionItem> _completionItems;

    public static async Task<object> Complete(string path, string source, int line, int column)
    {
        var doc = Sync(path, source);
        var text = await doc.GetTextAsync();
        var pos = Offset(text, line, column);
        var service = CompletionService.GetService(doc);
        if (service is null) return Array.Empty<object>();
        var list = await service.GetCompletionsAsync(doc, pos);
        _completionDoc = doc;
        _completionItems = list.ItemsList.ToImmutableArray();
        var span = list.Span;
        return new
        {
            start = Pos(text, span.Start),
            end = Pos(text, span.End),
            items = _completionItems.Select((item, i) => new
            {
                label = item.DisplayTextPrefix + item.DisplayText + item.DisplayTextSuffix,
                kind = Kind(item.Tags),
                insert = Insertion(item),
                filter = item.FilterText,
                sort = item.SortText,
                detail = item.InlineDescription,
                preselect = item.Rules.MatchPriority > 0,
                i,
            }),
        };
    }

    private static string Insertion(CompletionItem item)
    {
#pragma warning disable CS0618
        if (item.Properties.TryGetValue("InsertionText", out var t) && !string.IsNullOrEmpty(t)) return t;
#pragma warning restore CS0618
        return item.DisplayText;
    }

    private static string Kind(ImmutableArray<string> tags)
    {
        foreach (var t in tags)
        {
            switch (t)
            {
                case WellKnownTags.Class: case WellKnownTags.Structure: case WellKnownTags.Interface: case WellKnownTags.Enum:
                case WellKnownTags.Delegate: case WellKnownTags.Method: case WellKnownTags.ExtensionMethod: case WellKnownTags.Property:
                case WellKnownTags.Field: case WellKnownTags.Event: case WellKnownTags.Local: case WellKnownTags.Parameter:
                case WellKnownTags.Keyword: case WellKnownTags.Namespace: case WellKnownTags.Constant: case WellKnownTags.EnumMember:
                case WellKnownTags.TypeParameter: case WellKnownTags.Snippet: case WellKnownTags.RangeVariable:
                    return t;
            }
        }
        return "Text";
    }

    public static async Task<object> CompletionDoc(int index)
    {
        if (_completionDoc is null || index < 0 || index >= _completionItems.Length) return new { };
        var service = CompletionService.GetService(_completionDoc);
        var desc = service is null ? null : await service.GetDescriptionAsync(_completionDoc, _completionItems[index]);
        var lines = (desc?.Text ?? "").Split('\n', 2);
        return new { signature = lines[0].TrimEnd(), doc = lines.Length > 1 ? lines[1].Trim() : "" };
    }

    /* ---------------- hover ---------------- */

    public static async Task<object?> Hover(string path, string source, int line, int column)
    {
        var doc = Sync(path, source);
        var text = await doc.GetTextAsync();
        var pos = Offset(text, line, column);
        var service = QuickInfoService.GetService(doc);
        var info = service is null ? null : await service.GetQuickInfoAsync(doc, pos);
        if (info is null || info.Sections.IsEmpty) return null;
        string Section(string kind) => string.Join("\n", info.Sections.Where(s => s.Kind == kind).Select(s => s.Text));
        var signature = Section(QuickInfoSectionKinds.Description);
        var docs = string.Join("\n\n", new[]
        {
            Section(QuickInfoSectionKinds.DocumentationComments),
            Section(QuickInfoSectionKinds.TypeParameters),
            Section(QuickInfoSectionKinds.AnonymousTypes),
            Section(QuickInfoSectionKinds.Exception),
        }.Where(s => s.Length > 0));
        return new { signature, doc = docs, start = Pos(text, info.Span.Start), end = Pos(text, info.Span.End) };
    }

    /* ---------------- signature help ---------------- */

    public static async Task<object> Signatures(string path, string source, int line, int column)
    {
        var doc = Sync(path, source);
        var text = await doc.GetTextAsync();
        var pos = Offset(text, line, column);
        var root = await doc.GetSyntaxRootAsync();
        var model = await doc.GetSemanticModelAsync();
        if (root is null || model is null) return Array.Empty<object>();
        var token = root.FindToken(Math.Max(0, pos - 1));
        // The innermost argument list the cursor is inside.
        var args = token.Parent?.AncestorsAndSelf().OfType<BaseArgumentListSyntax>()
            .FirstOrDefault(a => a.OpenToken().SpanStart < pos && (a.CloseToken().IsMissing || pos <= a.CloseToken().SpanStart));
        if (args?.Parent is null) return Array.Empty<object>();

        var methods = new List<IMethodSymbol>();
        switch (args.Parent)
        {
            case InvocationExpressionSyntax inv:
                methods.AddRange(model.GetMemberGroup(inv.Expression).OfType<IMethodSymbol>());
                break;
            case BaseObjectCreationExpressionSyntax create:
                var type = model.GetTypeInfo(create).Type as INamedTypeSymbol;
                if (type != null) methods.AddRange(type.InstanceConstructors.Where(c => c.DeclaredAccessibility == Accessibility.Public || SymbolEqualityComparer.Default.Equals(c.ContainingAssembly, model.Compilation.Assembly)));
                break;
            case ConstructorInitializerSyntax init:
                if (model.GetSymbolInfo(init).CandidateSymbols.Concat([model.GetSymbolInfo(init).Symbol]).OfType<IMethodSymbol>().FirstOrDefault()?.ContainingType is { } t2)
                    methods.AddRange(t2.InstanceConstructors);
                break;
            case ElementAccessExpressionSyntax el:
                if (model.GetTypeInfo(el.Expression).Type is { } t3)
                    foreach (var p in t3.GetMembers().OfType<IPropertySymbol>().Where(p => p.IsIndexer)) if (p.GetMethod != null) methods.Add(p.GetMethod);
                break;
        }
        if (methods.Count == 0) return Array.Empty<object>();

        var index = args.Arguments.GetSeparators().Count(s => s.SpanStart < pos);
        var chosen = model.GetSymbolInfo(args.Parent).Symbol as IMethodSymbol;
        var ordered = methods.Distinct<IMethodSymbol>(SymbolEqualityComparer.Default)
            .OrderBy(m => SymbolEqualityComparer.Default.Equals(m, chosen) ? 0 : m.Parameters.Length > index || m.Parameters.Any(p => p.IsParams) ? 1 : 2)
            .ThenBy(m => m.Parameters.Length)
            .Take(30)
            .ToList();
        var fmt = SymbolDisplayFormat.MinimallyQualifiedFormat.WithParameterOptions(
            SymbolDisplayParameterOptions.IncludeType | SymbolDisplayParameterOptions.IncludeName | SymbolDisplayParameterOptions.IncludeDefaultValue | SymbolDisplayParameterOptions.IncludeParamsRefOut | SymbolDisplayParameterOptions.IncludeExtensionThis);
        return ordered.Select(m =>
        {
            var parts = m.Parameters.Select(p => p.ToDisplayString(fmt)).ToArray();
            var name = m.MethodKind == MethodKind.Constructor ? m.ContainingType.Name : m.MethodKind == MethodKind.PropertyGet ? m.ContainingType.Name : m.Name;
            var ret = m.MethodKind is MethodKind.Constructor ? "" : m.ReturnType.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat) + " ";
            var open = m.MethodKind == MethodKind.PropertyGet ? "[" : "(";
            var close = m.MethodKind == MethodKind.PropertyGet ? "]" : ")";
            var active = m.Parameters.Length == 0 ? 0 : Math.Min(index, m.Parameters.Length - 1);
            if (index >= m.Parameters.Length && !(m.Parameters.LastOrDefault()?.IsParams ?? false)) active = -1;
            return new
            {
                label = $"{ret}{name}{open}{string.Join(", ", parts)}{close}",
                @params = parts,
                index = active,
                doc = "",
            };
        }).ToArray();
    }

    /* ---------------- go to definition ---------------- */

    public static async Task<object?> Definition(string path, string source, int line, int column)
    {
        var doc = Sync(path, source);
        var text = await doc.GetTextAsync();
        var pos = Offset(text, line, column);
        var symbol = await SymbolFinder.FindSymbolAtPositionAsync(doc, pos);
        if (symbol is null) return null;
        var loc = (symbol is IMethodSymbol { PartialImplementationPart: { } impl } ? impl : symbol).Locations.FirstOrDefault(l => l.IsInSource);
        if (loc is null || loc.SourceTree?.FilePath == Compiler.GlobalUsingsPath) return null;
        var span = loc.GetLineSpan();
        return new { path = span.Path, line = span.StartLinePosition.Line + 1, column = span.StartLinePosition.Character };
    }

    /* ---------------- live errors and warnings ---------------- */

    public static async Task<object> Diagnostics(string path, string source)
    {
        var doc = Sync(path, source);
        var compilation = await doc.Project.GetCompilationAsync();
        var tree = await doc.GetSyntaxTreeAsync();
        if (compilation is null || tree is null) return Array.Empty<object>();
        var model = compilation.GetSemanticModel(tree);
        return model.GetDiagnostics()
            .Where(d => d.Severity >= DiagnosticSeverity.Warning && !d.IsSuppressed && d.Id != "CS5001" && d.Location.SourceTree == tree)
            .OrderBy(d => d.Location.SourceSpan.Start)
            .Take(500)
            .Select(d =>
            {
                var s = d.Location.GetLineSpan();
                return new
                {
                    line = s.StartLinePosition.Line + 1,
                    column = s.StartLinePosition.Character + 1,
                    endLine = s.EndLinePosition.Line + 1,
                    endColumn = s.EndLinePosition.Character + 1,
                    code = d.Id,
                    message = d.GetMessage(),
                    severity = d.Severity == DiagnosticSeverity.Error ? "error" : "warning",
                    unnecessary = d.Descriptor.CustomTags.Contains(WellKnownDiagnosticTags.Unnecessary),
                };
            }).ToArray();
    }

    /* ---------------- formatting ---------------- */

    public static async Task<string> Format(string path, string source)
    {
        var doc = Sync(path, source);
        var formatted = await Formatter.FormatAsync(doc);
        return (await formatted.GetTextAsync()).ToString();
    }
}

internal static class ArgumentListExtensions
{
    public static SyntaxToken OpenToken(this BaseArgumentListSyntax a) => a switch
    {
        ArgumentListSyntax l => l.OpenParenToken,
        BracketedArgumentListSyntax b => b.OpenBracketToken,
        _ => default,
    };

    public static SyntaxToken CloseToken(this BaseArgumentListSyntax a) => a switch
    {
        ArgumentListSyntax l => l.CloseParenToken,
        BracketedArgumentListSyntax b => b.CloseBracketToken,
        _ => default,
    };
}
