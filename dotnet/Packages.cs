using System.IO.Compression;
using System.Reflection;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;

namespace CSharpCode;

/// <summary>
/// NuGet packages, downloaded from nuget.org into ~/.packages so they keep
/// working offline. `dotnet add package X` installs one for every program
/// (like pip install); a `#:package X@1.2.3` line at the top of a file
/// (.NET 10 file-based apps) installs it the first time that file runs.
/// </summary>
internal static partial class Packages
{
    public const string Root = "/workspace/.packages";
    private const string Feed = "https://api.nuget.org/v3-flatcontainer/";
    private static string ListPath => Path.Combine(Root, "packages.json");

    /// <summary>Best first: the frameworks whose libraries this runtime can load.</summary>
    private static readonly string[] Frameworks =
    [
        "net10.0", "net9.0", "net8.0", "net7.0", "net6.0", "net5.0", "netcoreapp3.1", "netcoreapp3.0", "netcoreapp2.1", "netcoreapp2.0",
        "netstandard2.1", "netstandard2.0", "netstandard1.6", "netstandard1.5", "netstandard1.4", "netstandard1.3", "netstandard1.2", "netstandard1.1", "netstandard1.0",
    ];

    private static readonly HttpClient Http = new();

    public record Installed(string Id, string Version, bool Explicit, string[] Dlls);

    private static List<Installed>? _list;

    public static List<Installed> List
    {
        get
        {
            if (_list is null)
            {
                try
                {
                    _list = File.Exists(ListPath) ? JsonSerializer.Deserialize<List<Installed>>(File.ReadAllText(ListPath)) ?? [] : [];
                }
                catch (JsonException)
                {
                    _list = [];
                }
            }
            return _list;
        }
    }

    private static void Save()
    {
        Directory.CreateDirectory(Root);
        File.WriteAllText(ListPath, JsonSerializer.Serialize(List, new JsonSerializerOptions { WriteIndented = true }));
        _refs = null;
    }

    private static List<MetadataReference>? _refs;

    public static IEnumerable<MetadataReference> References
    {
        get
        {
            if (_refs is null)
            {
                _refs = [];
                foreach (var p in List)
                    foreach (var dll in p.Dlls)
                        if (File.Exists(dll)) _refs.Add(MetadataReference.CreateFromFile(dll));
            }
            return _refs;
        }
    }

    /// <summary>Loads a package's DLL when a program needs it.</summary>
    public static Assembly? Resolve(AssemblyName name)
    {
        foreach (var p in List)
            foreach (var dll in p.Dlls)
                if (string.Equals(Path.GetFileNameWithoutExtension(dll), name.Name, StringComparison.OrdinalIgnoreCase) && File.Exists(dll))
                    return Assembly.Load(File.ReadAllBytes(dll));
        return null;
    }

    private static HashSet<string>? _framework;

    /// <summary>Packages whose code is already part of .NET (System.Text.Json, …) don't need downloading.</summary>
    private static bool InFramework(string id)
    {
        _framework ??= Basic.Reference.Assemblies.Net100.References.All
            .Select(r => Path.GetFileNameWithoutExtension(r.FilePath ?? r.Display ?? ""))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        return _framework.Contains(id) || id.Equals("NETStandard.Library", StringComparison.OrdinalIgnoreCase)
            || id.StartsWith("Microsoft.NETCore.", StringComparison.OrdinalIgnoreCase)
            || id.StartsWith("runtime.", StringComparison.OrdinalIgnoreCase);
    }

    /* ---------------- #:package directives ---------------- */

    [GeneratedRegex(@"^\s*#:package\s+([A-Za-z0-9_.\-]+)(?:@(\S+))?", RegexOptions.Multiline)]
    private static partial Regex DirectiveRegex();

    public static IEnumerable<(string Id, string? Version)> Directives(string source)
    {
        foreach (Match m in DirectiveRegex().Matches(source))
            yield return (m.Groups[1].Value, m.Groups[2].Success ? m.Groups[2].Value : null);
    }

    /// <summary>Installs the packages that #:package lines ask for, if they aren't installed yet.</summary>
    public static async Task<bool> EnsureDirectives(IEnumerable<string> files, TextWriter err)
    {
        foreach (var f in files)
        {
            foreach (var (id, version) in Directives(File.ReadAllText(f)))
            {
                var have = List.FirstOrDefault(p => p.Id.Equals(id, StringComparison.OrdinalIgnoreCase));
                if (have != null && (version is null || version == "*" || have.Version == version)) continue;
                if (!await Add(id, version, explicitly: false, err)) return false;
            }
        }
        return true;
    }

    /* ---------------- installing ---------------- */

    public static async Task<bool> Add(string id, string? version, bool explicitly, TextWriter err)
    {
        try
        {
            var installed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            await Install(id, version, explicitly, installed, depth: 0);
            Save();
            return true;
        }
        catch (HttpRequestException e)
        {
            err.WriteLine($"error: Could not download {id} from nuget.org ({e.Message}). Packages need an internet connection the first time.");
        }
        catch (Exception e) when (e is InvalidOperationException or InvalidDataException or IOException)
        {
            err.WriteLine($"error: {e.Message}");
        }
        Save();
        return false;
    }

    private static async Task<string> LatestVersion(string id)
    {
        var json = await Get($"{Feed}{id.ToLowerInvariant()}/index.json", $"There is no package called {id} on nuget.org.");
        var versions = JsonDocument.Parse(json).RootElement.GetProperty("versions").EnumerateArray().Select(v => v.GetString()!).ToList();
        return versions.LastOrDefault(v => !v.Contains('-')) ?? versions.LastOrDefault()
            ?? throw new InvalidOperationException($"{id} has no versions on nuget.org.");
    }

    private static async Task<byte[]> Get(string url, string notFound)
    {
        using var res = await Http.GetAsync(url);
        if (res.StatusCode == System.Net.HttpStatusCode.NotFound) throw new InvalidOperationException(notFound);
        res.EnsureSuccessStatusCode();
        return await res.Content.ReadAsByteArrayAsync();
    }

    private static async Task Install(string id, string? version, bool explicitly, HashSet<string> seen, int depth)
    {
        if (!seen.Add(id) || InFramework(id)) return;
        if (version is null || version == "*") version = await LatestVersion(id);
        var existing = List.FirstOrDefault(p => p.Id.Equals(id, StringComparison.OrdinalIgnoreCase));
        // Keep a newer version that is already installed (a dependency's minimum version is just a minimum).
        if (existing != null && (existing.Version == version || (!explicitly && Compare(existing.Version, version) >= 0)))
        {
            if (explicitly && !existing.Explicit) List[List.IndexOf(existing)] = existing with { Explicit = true };
            return;
        }

        Host.Status($"Downloading {id} {version}…");
        Runner.Out.WriteLine($"{new string(' ', depth * 2)}  Downloading {id} {version}");
        Runner.Out.Flush();
        var lower = id.ToLowerInvariant();
        var bytes = await Get($"{Feed}{lower}/{version.ToLowerInvariant()}/{lower}.{version.ToLowerInvariant()}.nupkg", $"{id} has no version {version} on nuget.org.");
        using var zip = new ZipArchive(new MemoryStream(bytes));

        // Libraries for the best framework this runtime can use.
        var libs = zip.Entries.Where(e => e.FullName.StartsWith("lib/", StringComparison.OrdinalIgnoreCase) && e.FullName.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)).ToList();
        string? tfm = null;
        foreach (var fw in Frameworks)
        {
            if (libs.Any(e => e.FullName.Split('/')[1].Equals(fw, StringComparison.OrdinalIgnoreCase)))
            {
                tfm = fw;
                break;
            }
        }
        var dir = Path.Combine(Root, lower, version.ToLowerInvariant());
        var dlls = new List<string>();
        if (tfm != null)
        {
            Directory.CreateDirectory(dir);
            foreach (var e in libs.Where(e => e.FullName.Split('/')[1].Equals(tfm, StringComparison.OrdinalIgnoreCase) && e.FullName.Count(c => c == '/') == 2))
            {
                var target = Path.Combine(dir, e.Name);
                e.ExtractToFile(target, overwrite: true);
                dlls.Add(target);
            }
        }
        else if (libs.Count > 0)
        {
            throw new InvalidOperationException($"{id} {version} doesn't have a version for .NET 10 or .NET Standard, so it can't be used here.");
        }

        if (existing != null) List.Remove(existing);
        List.Add(new Installed(id, version, explicitly || existing?.Explicit == true, dlls.ToArray()));

        // Its dependencies, for the same framework.
        var nuspec = zip.Entries.FirstOrDefault(e => e.FullName.EndsWith(".nuspec", StringComparison.OrdinalIgnoreCase) && !e.FullName.Contains('/'));
        if (nuspec == null) return;
        XDocument doc;
        using (var s = nuspec.Open()) doc = XDocument.Load(s);
        var groups = doc.Descendants().Where(e => e.Name.LocalName == "group" && e.Parent?.Name.LocalName == "dependencies").ToList();
        IEnumerable<XElement> deps;
        if (groups.Count == 0)
        {
            deps = doc.Descendants().Where(e => e.Name.LocalName == "dependency");
        }
        else
        {
            XElement? best = null;
            foreach (var fw in Frameworks)
            {
                best = groups.FirstOrDefault(g => Normalize((string?)g.Attribute("targetFramework")) == fw);
                if (best != null) break;
            }
            best ??= groups.FirstOrDefault(g => g.Attribute("targetFramework") == null);
            deps = best?.Elements().Where(e => e.Name.LocalName == "dependency") ?? [];
        }
        foreach (var d in deps.ToList())
        {
            var depId = (string?)d.Attribute("id");
            if (depId is null) continue;
            await Install(depId, MinVersion((string?)d.Attribute("version")), false, seen, depth + 1);
        }
    }

    /// <summary>".NETStandard2.0" → "netstandard2.0", "net8.0" → "net8.0".</summary>
    private static string? Normalize(string? tfm)
    {
        if (tfm is null) return null;
        var t = tfm.ToLowerInvariant();
        if (t.StartsWith(".netstandard")) return "netstandard" + t[".netstandard".Length..];
        if (t.StartsWith(".netcoreapp")) return "netcoreapp" + t[".netcoreapp".Length..];
        return t;
    }

    /// <summary>"[1.2.3, )" or "1.2.3" → "1.2.3".</summary>
    private static string? MinVersion(string? range)
    {
        if (string.IsNullOrWhiteSpace(range)) return null;
        var v = range.Trim().TrimStart('[', '(').Split(',')[0].Trim().TrimEnd(']', ')');
        return v.Length == 0 ? null : v;
    }

    private static int Compare(string a, string b)
    {
        static Version P(string s) => Version.TryParse(s.Split('-')[0], out var v) ? v : new Version(0, 0);
        return P(a).CompareTo(P(b));
    }

    public static bool Remove(string id)
    {
        var p = List.FirstOrDefault(x => x.Id.Equals(id, StringComparison.OrdinalIgnoreCase));
        if (p is null) return false;
        List.Remove(p);
        var dir = Path.Combine(Root, p.Id.ToLowerInvariant());
        if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
        Save();
        return true;
    }
}
