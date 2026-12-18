// csharpcode's Console.
//
// .NET's browser runtime has no terminal, so System.Console throws
// PlatformNotSupportedException for colours, ReadKey, the cursor and the
// window size. csharpcode compiles this class into a small library that every
// program references. It lives in the global namespace, and C# looks there
// before it looks in `using System;`, so `Console.X` in a program means this
// class. Everything System.Console can do in the browser is passed straight
// through; the rest is sent to csharpcode's terminal as ANSI escape codes.
//
// Programs that write System.Console.X in full get the runtime's own Console:
// output and ReadLine still work there, but colours and ReadKey don't.
#nullable enable
using System;
using System.IO;
using System.Text;

/// <summary>Represents the standard input, output and error streams for console applications (csharpcode's terminal).</summary>
public static class Console
{
    /// <summary>Set by csharpcode: asks the terminal for something and waits for the answer.</summary>
    public static Func<string, string?, string?>? HostRequest;
    /// <summary>Set by csharpcode: whether a key press is waiting.</summary>
    public static Func<bool>? HostKeyAvailable;

    private static ConsoleColor _fg = ConsoleColor.Gray;
    private static ConsoleColor _bg = ConsoleColor.Black;
    private static bool _cursorVisible = true;
    private static string _title = "";

    /// <summary>Resets colours and other state between program runs.</summary>
    public static void HostReset()
    {
        _fg = ConsoleColor.Gray;
        _bg = ConsoleColor.Black;
        _cursorVisible = true;
        _title = "";
    }

    private static string? Ask(string kind, string? arg = null)
    {
        System.Console.Out.Flush();
        if (HostRequest is null) throw new PlatformNotSupportedException("The terminal isn't connected.");
        return HostRequest(kind, arg);
    }

    private static void Ansi(string code)
    {
        System.Console.Out.Write("\u001b[" + code);
    }

    /* ---------------- streams ---------------- */

    public static TextReader In => System.Console.In;
    public static TextWriter Out => System.Console.Out;
    public static TextWriter Error => System.Console.Error;
    public static Encoding InputEncoding { get => Encoding.UTF8; set { } }
    public static Encoding OutputEncoding { get => Encoding.UTF8; set { } }
    public static bool IsInputRedirected => false;
    public static bool IsOutputRedirected => false;
    public static bool IsErrorRedirected => false;
    public static void SetIn(TextReader newIn) => System.Console.SetIn(newIn);
    public static void SetOut(TextWriter newOut) => System.Console.SetOut(newOut);
    public static void SetError(TextWriter newError) => System.Console.SetError(newError);
    public static Stream OpenStandardInput() => System.Console.OpenStandardInput();
    public static Stream OpenStandardInput(int bufferSize) => System.Console.OpenStandardInput(bufferSize);
    public static Stream OpenStandardOutput() => System.Console.OpenStandardOutput();
    public static Stream OpenStandardOutput(int bufferSize) => System.Console.OpenStandardOutput(bufferSize);
    public static Stream OpenStandardError() => System.Console.OpenStandardError();
    public static Stream OpenStandardError(int bufferSize) => System.Console.OpenStandardError(bufferSize);
#pragma warning disable CS0067
    public static event ConsoleCancelEventHandler? CancelKeyPress;
#pragma warning restore CS0067
    public static bool TreatControlCAsInput { get; set; }

    /* ---------------- input ---------------- */

    public static int Read() => System.Console.Read();
    public static string? ReadLine() => System.Console.ReadLine();

    /// <summary>Waits for the next key press and shows it in the terminal.</summary>
    public static ConsoleKeyInfo ReadKey() => ReadKey(false);

    /// <summary>Waits for the next key press. With intercept true, the key isn't shown.</summary>
    public static ConsoleKeyInfo ReadKey(bool intercept)
    {
        var data = Ask("key") ?? throw new InvalidOperationException("No more input (Ctrl+D).");
        var key = Keys.Parse(data);
        if (!intercept)
        {
            if (key.Key == ConsoleKey.Enter) System.Console.Out.Write('\n');
            else if (key.KeyChar >= ' ' && key.KeyChar != '\u007f') System.Console.Out.Write(key.KeyChar);
        }
        return key;
    }

    /// <summary>True when a key has been pressed and ReadKey will return it without waiting.</summary>
    public static bool KeyAvailable
    {
        get
        {
            System.Console.Out.Flush();
            return HostKeyAvailable?.Invoke() ?? false;
        }
    }

    public static bool CapsLock => false;
    public static bool NumberLock => false;

    /* ---------------- output ---------------- */

    public static void Write(bool value) => System.Console.Write(value);
    public static void Write(char value) => System.Console.Write(value);
    public static void Write(char[]? buffer) => System.Console.Write(buffer);
    public static void Write(char[] buffer, int index, int count) => System.Console.Write(buffer, index, count);
    public static void Write(decimal value) => System.Console.Write(value);
    public static void Write(double value) => System.Console.Write(value);
    public static void Write(float value) => System.Console.Write(value);
    public static void Write(int value) => System.Console.Write(value);
    public static void Write(uint value) => System.Console.Write(value);
    public static void Write(long value) => System.Console.Write(value);
    public static void Write(ulong value) => System.Console.Write(value);
    public static void Write(object? value) => System.Console.Write(value);
    public static void Write(string? value) => System.Console.Write(value);
    public static void Write(ReadOnlySpan<char> value) => System.Console.Out.Write(value);
    public static void Write([System.Diagnostics.CodeAnalysis.StringSyntax("CompositeFormat")] string format, object? arg0) => System.Console.Write(format, arg0);
    public static void Write([System.Diagnostics.CodeAnalysis.StringSyntax("CompositeFormat")] string format, object? arg0, object? arg1) => System.Console.Write(format, arg0, arg1);
    public static void Write([System.Diagnostics.CodeAnalysis.StringSyntax("CompositeFormat")] string format, object? arg0, object? arg1, object? arg2) => System.Console.Write(format, arg0, arg1, arg2);
    public static void Write([System.Diagnostics.CodeAnalysis.StringSyntax("CompositeFormat")] string format, params object?[]? arg) => System.Console.Write(format, arg!);
    public static void Write([System.Diagnostics.CodeAnalysis.StringSyntax("CompositeFormat")] string format, params ReadOnlySpan<object?> arg) => System.Console.Write(format, arg);

    public static void WriteLine() => System.Console.WriteLine();
    public static void WriteLine(bool value) => System.Console.WriteLine(value);
    public static void WriteLine(char value) => System.Console.WriteLine(value);
    public static void WriteLine(char[]? buffer) => System.Console.WriteLine(buffer);
    public static void WriteLine(char[] buffer, int index, int count) => System.Console.WriteLine(buffer, index, count);
    public static void WriteLine(decimal value) => System.Console.WriteLine(value);
    public static void WriteLine(double value) => System.Console.WriteLine(value);
    public static void WriteLine(float value) => System.Console.WriteLine(value);
    public static void WriteLine(int value) => System.Console.WriteLine(value);
    public static void WriteLine(uint value) => System.Console.WriteLine(value);
    public static void WriteLine(long value) => System.Console.WriteLine(value);
    public static void WriteLine(ulong value) => System.Console.WriteLine(value);
    public static void WriteLine(object? value) => System.Console.WriteLine(value);
    public static void WriteLine(string? value) => System.Console.WriteLine(value);
    public static void WriteLine(ReadOnlySpan<char> value) => System.Console.Out.WriteLine(value);
    public static void WriteLine([System.Diagnostics.CodeAnalysis.StringSyntax("CompositeFormat")] string format, object? arg0) => System.Console.WriteLine(format, arg0);
    public static void WriteLine([System.Diagnostics.CodeAnalysis.StringSyntax("CompositeFormat")] string format, object? arg0, object? arg1) => System.Console.WriteLine(format, arg0, arg1);
    public static void WriteLine([System.Diagnostics.CodeAnalysis.StringSyntax("CompositeFormat")] string format, object? arg0, object? arg1, object? arg2) => System.Console.WriteLine(format, arg0, arg1, arg2);
    public static void WriteLine([System.Diagnostics.CodeAnalysis.StringSyntax("CompositeFormat")] string format, params object?[]? arg) => System.Console.WriteLine(format, arg!);
    public static void WriteLine([System.Diagnostics.CodeAnalysis.StringSyntax("CompositeFormat")] string format, params ReadOnlySpan<object?> arg) => System.Console.WriteLine(format, arg);

    /* ---------------- colours ---------------- */

    private static int Sgr(ConsoleColor c) => c switch
    {
        ConsoleColor.Black => 30,
        ConsoleColor.DarkRed => 31,
        ConsoleColor.DarkGreen => 32,
        ConsoleColor.DarkYellow => 33,
        ConsoleColor.DarkBlue => 34,
        ConsoleColor.DarkMagenta => 35,
        ConsoleColor.DarkCyan => 36,
        ConsoleColor.Gray => 37,
        ConsoleColor.DarkGray => 90,
        ConsoleColor.Red => 91,
        ConsoleColor.Green => 92,
        ConsoleColor.Yellow => 93,
        ConsoleColor.Blue => 94,
        ConsoleColor.Magenta => 95,
        ConsoleColor.Cyan => 96,
        _ => 97,
    };

    /// <summary>The colour of text written from now on.</summary>
    public static ConsoleColor ForegroundColor
    {
        get => _fg;
        set
        {
            if (value < ConsoleColor.Black || value > ConsoleColor.White) throw new ArgumentException("Not a ConsoleColor.", nameof(value));
            _fg = value;
            Ansi(Sgr(value) + "m");
        }
    }

    /// <summary>The background colour of text written from now on.</summary>
    public static ConsoleColor BackgroundColor
    {
        get => _bg;
        set
        {
            if (value < ConsoleColor.Black || value > ConsoleColor.White) throw new ArgumentException("Not a ConsoleColor.", nameof(value));
            _bg = value;
            Ansi(value == ConsoleColor.Black ? "49m" : (Sgr(value) + 10) + "m");
        }
    }

    /// <summary>Goes back to the terminal's normal colours.</summary>
    public static void ResetColor()
    {
        _fg = ConsoleColor.Gray;
        _bg = ConsoleColor.Black;
        Ansi("0m");
    }

    /* ---------------- screen and cursor ---------------- */

    /// <summary>Clears the terminal and moves the cursor to the top left.</summary>
    public static void Clear()
    {
        Ansi("2J");
        Ansi("3J");
        Ansi("H");
    }

    private static (int Left, int Top) Size()
    {
        var s = Ask("size")?.Split(',');
        return s is { Length: 2 } ? (int.Parse(s[0]), int.Parse(s[1])) : (80, 24);
    }

    /// <summary>The cursor's column and row, counted from 0.</summary>
    public static (int Left, int Top) GetCursorPosition()
    {
        var s = Ask("cursor")?.Split(',');
        return s is { Length: 2 } ? (int.Parse(s[0]), int.Parse(s[1])) : (0, 0);
    }

    /// <summary>Moves the cursor to a column and row, counted from 0.</summary>
    public static void SetCursorPosition(int left, int top)
    {
        if (left < 0 || left >= short.MaxValue) throw new ArgumentOutOfRangeException(nameof(left));
        if (top < 0 || top >= short.MaxValue) throw new ArgumentOutOfRangeException(nameof(top));
        Ansi($"{top + 1};{left + 1}H");
    }

    public static int CursorLeft
    {
        get => GetCursorPosition().Left;
        set => SetCursorPosition(value, CursorTop);
    }

    public static int CursorTop
    {
        get => GetCursorPosition().Top;
        set => SetCursorPosition(CursorLeft, value);
    }

    public static bool CursorVisible
    {
        get => _cursorVisible;
        set
        {
            _cursorVisible = value;
            Ansi(value ? "?25h" : "?25l");
        }
    }

    public static int CursorSize { get => 25; set { } }

    public static int WindowWidth { get => Size().Left; set { } }
    public static int WindowHeight { get => Size().Top; set { } }
    public static int BufferWidth { get => WindowWidth; set { } }
    public static int BufferHeight { get => WindowHeight; set { } }
    public static int LargestWindowWidth => WindowWidth;
    public static int LargestWindowHeight => WindowHeight;
    public static int WindowLeft { get => 0; set { } }
    public static int WindowTop { get => 0; set { } }
    public static void SetWindowSize(int width, int height) { }
    public static void SetWindowPosition(int left, int top) { }
    public static void SetBufferSize(int width, int height) { }
    public static void MoveBufferArea(int sourceLeft, int sourceTop, int sourceWidth, int sourceHeight, int targetLeft, int targetTop) =>
        throw new PlatformNotSupportedException("MoveBufferArea isn't available in csharpcode's terminal.");
    public static void MoveBufferArea(int sourceLeft, int sourceTop, int sourceWidth, int sourceHeight, int targetLeft, int targetTop, char sourceChar, ConsoleColor sourceForeColor, ConsoleColor sourceBackColor) =>
        throw new PlatformNotSupportedException("MoveBufferArea isn't available in csharpcode's terminal.");

    public static string Title
    {
        get => _title;
        set => _title = value ?? throw new ArgumentNullException(nameof(value));
    }

    public static void Beep() => System.Console.Out.Write('\a');
    public static void Beep(int frequency, int duration) => Beep();

    /* ---------------- keys ---------------- */

    private static class Keys
    {
        public static ConsoleKeyInfo Parse(string d)
        {
            switch (d)
            {
                case "\r":
                case "\n": return K('\r', ConsoleKey.Enter);
                case "\t": return K('\t', ConsoleKey.Tab);
                case "\u001b[Z": return K('\t', ConsoleKey.Tab, shift: true);
                case "\u007f":
                case "\b": return K('\b', ConsoleKey.Backspace);
                case "\u001b": return K('\u001b', ConsoleKey.Escape);
                case " ": return K(' ', ConsoleKey.Spacebar);
                case "\u001b[A": case "\u001bOA": return K('\0', ConsoleKey.UpArrow);
                case "\u001b[B": case "\u001bOB": return K('\0', ConsoleKey.DownArrow);
                case "\u001b[C": case "\u001bOC": return K('\0', ConsoleKey.RightArrow);
                case "\u001b[D": case "\u001bOD": return K('\0', ConsoleKey.LeftArrow);
                case "\u001b[H": case "\u001bOH": case "\u001b[1~": return K('\0', ConsoleKey.Home);
                case "\u001b[F": case "\u001bOF": case "\u001b[4~": return K('\0', ConsoleKey.End);
                case "\u001b[2~": return K('\0', ConsoleKey.Insert);
                case "\u001b[3~": return K('\0', ConsoleKey.Delete);
                case "\u001b[5~": return K('\0', ConsoleKey.PageUp);
                case "\u001b[6~": return K('\0', ConsoleKey.PageDown);
                case "\u001bOP": return K('\0', ConsoleKey.F1);
                case "\u001bOQ": return K('\0', ConsoleKey.F2);
                case "\u001bOR": return K('\0', ConsoleKey.F3);
                case "\u001bOS": return K('\0', ConsoleKey.F4);
                case "\u001b[15~": return K('\0', ConsoleKey.F5);
                case "\u001b[17~": return K('\0', ConsoleKey.F6);
                case "\u001b[18~": return K('\0', ConsoleKey.F7);
                case "\u001b[19~": return K('\0', ConsoleKey.F8);
                case "\u001b[20~": return K('\0', ConsoleKey.F9);
                case "\u001b[21~": return K('\0', ConsoleKey.F10);
                case "\u001b[23~": return K('\0', ConsoleKey.F11);
                case "\u001b[24~": return K('\0', ConsoleKey.F12);
            }
            // Arrow keys with Shift/Alt/Ctrl: ESC [ 1 ; m X
            if (d.Length == 6 && d.StartsWith("\u001b[1;"))
            {
                var m = d[4] - '1';
                var key = d[5] switch { 'A' => ConsoleKey.UpArrow, 'B' => ConsoleKey.DownArrow, 'C' => ConsoleKey.RightArrow, 'D' => ConsoleKey.LeftArrow, 'H' => ConsoleKey.Home, 'F' => ConsoleKey.End, _ => (ConsoleKey)0 };
                return new ConsoleKeyInfo('\0', key, (m & 1) != 0, (m & 2) != 0, (m & 4) != 0);
            }
            if (d.Length == 2 && d[0] == '\u001b')
            {
                var inner = Parse(d.Substring(1));
                return new ConsoleKeyInfo(inner.KeyChar, inner.Key, (inner.Modifiers & ConsoleModifiers.Shift) != 0, true, (inner.Modifiers & ConsoleModifiers.Control) != 0);
            }
            if (d.Length == 1)
            {
                var c = d[0];
                if (c >= '\u0001' && c <= '\u001a') return new ConsoleKeyInfo(c, ConsoleKey.A + (c - 1), false, false, true);
                if (c >= 'a' && c <= 'z') return K(c, ConsoleKey.A + (c - 'a'));
                if (c >= 'A' && c <= 'Z') return K(c, ConsoleKey.A + (c - 'A'), shift: true);
                if (c >= '0' && c <= '9') return K(c, ConsoleKey.D0 + (c - '0'));
                var shifted = "~!@#$%^&*()_+{}|:\"<>?".IndexOf(c) >= 0;
                var oem = c switch
                {
                    ';' or ':' => ConsoleKey.Oem1,
                    '=' or '+' => ConsoleKey.OemPlus,
                    ',' or '<' => ConsoleKey.OemComma,
                    '-' or '_' => ConsoleKey.OemMinus,
                    '.' or '>' => ConsoleKey.OemPeriod,
                    '/' or '?' => ConsoleKey.Oem2,
                    '`' or '~' => ConsoleKey.Oem3,
                    '[' or '{' => ConsoleKey.Oem4,
                    '\\' or '|' => ConsoleKey.Oem5,
                    ']' or '}' => ConsoleKey.Oem6,
                    '\'' or '"' => ConsoleKey.Oem7,
                    '!' => ConsoleKey.D1, '@' => ConsoleKey.D2, '#' => ConsoleKey.D3, '$' => ConsoleKey.D4, '%' => ConsoleKey.D5,
                    '^' => ConsoleKey.D6, '&' => ConsoleKey.D7, '*' => ConsoleKey.D8, '(' => ConsoleKey.D9, ')' => ConsoleKey.D0,
                    _ => (ConsoleKey)0,
                };
                return K(c, oem, shift: shifted);
            }
            // Anything else (pasted text, unusual keys): its first character.
            return K(d.Length > 0 ? d[0] : '\0', 0);
        }

        private static ConsoleKeyInfo K(char c, ConsoleKey key, bool shift = false) => new(c, key, shift, false, false);
    }
}
