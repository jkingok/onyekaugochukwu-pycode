using System.IO.Compression;
using System.Text;
using System.Text.Json;

namespace CSharpCode;

/// <summary>ZIP backups of the workspace plus the app's browser data (csharpcode-state.json).</summary>
internal static class Backup
{
    public const string Workspace = "/workspace";
    private const string StateFile = "csharpcode-state.json";
    private const string Prefix = "csharpcode:";

    public static byte[] Export(string stateJson)
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
        {
            void Walk(string dir)
            {
                foreach (var f in Directory.GetFiles(dir).Order(StringComparer.Ordinal))
                {
                    var entry = zip.CreateEntry(Path.GetRelativePath(Workspace, f).Replace('\\', '/'), CompressionLevel.Optimal);
                    using var s = entry.Open();
                    using var src = File.OpenRead(f);
                    src.CopyTo(s);
                }
                foreach (var d in Directory.GetDirectories(dir).Order(StringComparer.Ordinal)) Walk(d);
            }
            Walk(Workspace);
            var state = zip.CreateEntry(StateFile, CompressionLevel.Optimal);
            using var w = new StreamWriter(state.Open(), new UTF8Encoding(false));
            w.Write(stateJson);
        }
        return ms.ToArray();
    }

    /// <summary>
    /// Replaces the workspace with a backup's files, checking everything first.
    /// Returns the browser data saved in it, for the page to restore.
    /// </summary>
    public static string Restore(byte[] data)
    {
        using var zip = OpenZip(data);
        var stateEntries = zip.Entries.Where(e => e.FullName == StateFile).ToList();
        if (stateEntries.Count != 1) throw new InvalidDataException("The backup ZIP is missing csharpcode browser data.");
        string stateText;
        using (var r = new StreamReader(stateEntries[0].Open(), Encoding.UTF8)) stateText = r.ReadToEnd();
        Validate(stateText);

        var stage = Path.Combine(Workspace, ".csharpcode-restore-" + Guid.NewGuid().ToString("N")[..8]);
        string? old = null;
        try
        {
            Directory.CreateDirectory(stage);
            var seen = new HashSet<string>();
            foreach (var item in zip.Entries)
            {
                if (item == stateEntries[0]) continue;
                var name = item.FullName;
                if (name.Contains('\\') || name.StartsWith('/')) throw new InvalidDataException("The backup contains an unsafe file path.");
                var isDir = name.EndsWith('/');
                var parts = name.TrimEnd('/').Split('/');
                if (parts.Length == 0 || parts.Any(p => p is "" or "." or "..")) throw new InvalidDataException("The backup contains an unsafe file path.");
                if (parts[0].StartsWith(".csharpcode-restore-") || parts[0].StartsWith(".csharpcode-previous-")) throw new InvalidDataException("The backup contains a reserved file path.");
                var path = string.Join('/', parts);
                if (!seen.Add(path)) throw new InvalidDataException("The backup contains duplicate file paths.");
                // Unix file type bits: only plain files and folders.
                var mode = (item.ExternalAttributes >> 16) & 0xF000;
                if (mode != 0 && mode != 0x8000 && mode != 0x4000) throw new InvalidDataException("The backup contains an unsupported file type.");
                if (mode == 0x4000 && !isDir) throw new InvalidDataException("The backup contains an unsupported file type.");
                var target = Path.Combine(stage, path);
                if (isDir) Directory.CreateDirectory(target);
                else
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                    using var src = item.Open();
                    using var dst = File.Create(target);
                    src.CopyTo(dst);
                }
            }

            old = Path.Combine(Workspace, ".csharpcode-previous-" + Guid.NewGuid().ToString("N")[..8]);
            Directory.CreateDirectory(old);
            var originals = Directory.EnumerateFileSystemEntries(Workspace).Where(p => p != stage && p != old).ToList();
            var movedOld = new List<string>();
            var movedNew = new List<string>();
            try
            {
                foreach (var p in originals)
                {
                    Move(p, Path.Combine(old, Path.GetFileName(p)));
                    movedOld.Add(Path.GetFileName(p));
                }
                foreach (var p in Directory.EnumerateFileSystemEntries(stage).ToList())
                {
                    Move(p, Path.Combine(Workspace, Path.GetFileName(p)));
                    movedNew.Add(Path.GetFileName(p));
                }
            }
            catch
            {
                foreach (var n in movedNew) Delete(Path.Combine(Workspace, n));
                foreach (var n in movedOld) Move(Path.Combine(old, n), Path.Combine(Workspace, n));
                throw;
            }
            Directory.Delete(old, recursive: true);
            old = null;
        }
        finally
        {
            if (Directory.Exists(stage)) Directory.Delete(stage, recursive: true);
            if (old != null && Directory.Exists(old) && !Directory.EnumerateFileSystemEntries(old).Any()) Directory.Delete(old);
        }
        return stateText;
    }

    private static ZipArchive OpenZip(byte[] data)
    {
        try
        {
            var zip = new ZipArchive(new MemoryStream(data), ZipArchiveMode.Read);
            // Read every entry once, so a corrupt archive fails before anything changes.
            foreach (var e in zip.Entries)
            {
                if (e.FullName.EndsWith('/')) continue;
                using var s = e.Open();
                s.CopyTo(Stream.Null);
            }
            return zip;
        }
        catch (InvalidDataException)
        {
            throw new InvalidDataException("The backup ZIP is corrupt.");
        }
    }

    private static void Validate(string stateText)
    {
        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(stateText);
        }
        catch (JsonException)
        {
            throw new InvalidDataException("The backup contains invalid csharpcode browser data.");
        }
        if (doc.RootElement.ValueKind != JsonValueKind.Array) throw new InvalidDataException("The backup contains invalid csharpcode browser data.");
        var keys = new HashSet<string>();
        foreach (var item in doc.RootElement.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Array || item.GetArrayLength() != 2 ||
                item[0].ValueKind != JsonValueKind.String ||
                !item[0].GetString()!.StartsWith(Prefix) ||
                item[0].GetString() == Prefix + "backup" ||
                !keys.Add(item[0].GetString()!) ||
                (item[1].ValueKind != JsonValueKind.Null && item[1].ValueKind != JsonValueKind.String))
                throw new InvalidDataException("The backup contains invalid csharpcode browser data.");
        }
    }

    private static void Move(string from, string to)
    {
        if (Directory.Exists(from)) Directory.Move(from, to);
        else File.Move(from, to);
    }

    private static void Delete(string p)
    {
        if (Directory.Exists(p)) Directory.Delete(p, recursive: true);
        else if (File.Exists(p)) File.Delete(p);
    }
}
