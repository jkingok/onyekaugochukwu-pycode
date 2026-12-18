using System.Diagnostics;
using System.Runtime.InteropServices.JavaScript;
using System.Text;

namespace CSharpCode;

/// <summary>Calls into the worker's JavaScript (src/dotnet/worker.ts, module "host").</summary>
internal static partial class Host
{
    /// <summary>Sends program output to the terminal.</summary>
    [JSImport("write", "host")]
    internal static partial void Write(string text, bool error);

    /// <summary>
    /// Asks the terminal for something and blocks until it answers:
    /// "line" (a typed line), "key" (one key press), "cursor" ("col,row"), "size" ("cols,rows").
    /// Returns null at end of input (Ctrl+D). Throws when Ctrl+C was pressed.
    /// </summary>
    [JSImport("request", "host")]
    internal static partial string? Request(string kind, string? arg);

    [JSImport("keyAvailable", "host")]
    internal static partial bool KeyAvailable();

    /// <summary>True once the user pressed Ctrl+C (or Stop) for the running program.</summary>
    [JSImport("interrupted", "host")]
    internal static partial bool Interrupted();

    /// <summary>Text the editor shows while the engine is busy (e.g. "Downloading Humanizer…").</summary>
    [JSImport("status", "host")]
    internal static partial void Status(string text);

    internal static string? RequestChecked(string kind, string? arg = null)
    {
        Runner.Out.Flush();
        Runner.Err.Flush();
        var reply = Request(kind, arg);
        if (reply == "\u0003") throw new OperationCanceledException("Stopped with Ctrl+C.");
        return reply;
    }
}

/// <summary>Console output: buffered, and sent to the terminal often enough to look live.</summary>
internal sealed class HostWriter(bool error) : TextWriter
{
    private readonly StringBuilder _buf = new();
    private readonly Stopwatch _since = Stopwatch.StartNew();
    private int _checks;

    public override Encoding Encoding => Encoding.UTF8;

    public override void Write(char value)
    {
        _buf.Append(value);
        Maybe();
    }

    public override void Write(string? value)
    {
        if (value is null) return;
        _buf.Append(value);
        Maybe();
    }

    public override void Write(char[] buffer, int index, int count)
    {
        _buf.Append(buffer, index, count);
        Maybe();
    }

    public override void Write(ReadOnlySpan<char> buffer)
    {
        _buf.Append(buffer);
        Maybe();
    }

    public override void WriteLine(string? value)
    {
        _buf.Append(value).Append('\n');
        Maybe();
    }

    private void Maybe()
    {
        // Ctrl+C: stop programs that keep printing. (Programs that loop without
        // printing are stopped by restarting the engine.)
        if (++_checks >= 64 || _since.ElapsedMilliseconds > 25)
        {
            _checks = 0;
            if (Runner.Running && Host.Interrupted()) throw new OperationCanceledException("Stopped with Ctrl+C.");
        }
        if (_buf.Length > 16_000 || _since.ElapsedMilliseconds > 25) Flush();
    }

    public override void Flush()
    {
        if (_buf.Length > 0)
        {
            Host.Write(_buf.ToString(), error);
            _buf.Clear();
        }
        _since.Restart();
    }
}

/// <summary>Console input: each ReadLine asks the terminal for a typed line.</summary>
internal sealed class HostReader : TextReader
{
    private string? _pending;
    private int _pos;

    public override string? ReadLine()
    {
        if (_pending != null)
        {
            var rest = _pending[_pos..];
            _pending = null;
            return rest.TrimEnd('\n');
        }
        return Host.RequestChecked("line");
    }

    public override int Peek()
    {
        if (!Fill()) return -1;
        return _pending![_pos];
    }

    public override int Read()
    {
        if (!Fill()) return -1;
        var c = _pending![_pos++];
        if (_pos >= _pending.Length) _pending = null;
        return c;
    }

    public override string ReadToEnd()
    {
        var sb = new StringBuilder();
        string? line;
        while ((line = ReadLine()) != null) sb.Append(line).Append('\n');
        return sb.ToString();
    }

    private bool Fill()
    {
        if (_pending != null) return true;
        var line = Host.RequestChecked("line");
        if (line == null) return false;
        _pending = line + "\n";
        _pos = 0;
        return true;
    }

    public void Reset() => _pending = null;
}
