// The starter workspace students see the first time they open csharpcode:
// a welcome program, console games that use colours and key presses, a
// program split over several files, unit tests, and the Naija Mart data
// (the same made-up online store as in dbify) as CSV files.
import store from './naija-mart.json';

function csv(columns: string[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [columns.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\n') + '\n';
}

export function sampleFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const t of (store as { tables: { name: string; columns: { name: string }[]; rows: unknown[][] }[] }).tables) {
    files[`data/${t.name}.csv`] = csv(t.columns.map((c) => c.name), t.rows);
  }

  files['welcome.cs'] = `// Welcome to csharpcode!
//
// Press the Run button (or F5) to run this file. Its output appears in the
// terminal below, where you can also type commands such as:
//
//     dotnet run welcome.cs
//     ls
//     csharp            (interactive C#)

Console.Write("What is your name? ");
string? name = Console.ReadLine();
Console.WriteLine($"Hello, {name}! Let's count to five:");

for (int number = 1; number <= 5; number++)
{
    Console.WriteLine($"{number} squared is {number * number}");
}
`;

  files['examples/guess.cs'] = `// A number-guessing game: Console.ReadLine, int.TryParse and colours.
// Run it with F5, or in the terminal:  dotnet run examples/guess.cs

var secret = Random.Shared.Next(1, 101);
Console.WriteLine("I'm thinking of a number from 1 to 100.");

for (int tries = 1; ; tries++)
{
    Console.Write($"Guess #{tries}: ");
    var text = Console.ReadLine();
    if (text is null) break; // Ctrl+D

    if (!int.TryParse(text, out var guess))
    {
        Console.ForegroundColor = ConsoleColor.Yellow;
        Console.WriteLine("Please type a whole number.");
        Console.ResetColor();
        continue;
    }

    if (guess == secret)
    {
        Console.ForegroundColor = ConsoleColor.Green;
        Console.WriteLine($"Yes! It was {secret}. You needed {tries} tries.");
        Console.ResetColor();
        break;
    }

    Console.ForegroundColor = ConsoleColor.Cyan;
    Console.WriteLine(guess < secret ? "Higher..." : "Lower...");
    Console.ResetColor();
}
`;

  files['examples/menu.cs'] = `// A menu you drive with the arrow keys: Console.ReadKey, colours and the cursor.
// Run it with F5. Use Up/Down and Enter; Escape quits.

string[] choices = ["Jollof rice", "Suya", "Puff-puff", "Pounded yam"];
int selected = 0;

Console.Clear();
Console.CursorVisible = false;
Console.WriteLine("What would you like to eat? (Up/Down, Enter)");
var top = Console.CursorTop;

while (true)
{
    Console.SetCursorPosition(0, top);
    for (int i = 0; i < choices.Length; i++)
    {
        if (i == selected)
        {
            Console.BackgroundColor = ConsoleColor.DarkBlue;
            Console.ForegroundColor = ConsoleColor.White;
            Console.WriteLine($" > {choices[i],-14}");
        }
        else
        {
            Console.ResetColor();
            Console.WriteLine($"   {choices[i],-14}");
        }
    }
    Console.ResetColor();

    var key = Console.ReadKey(intercept: true);
    if (key.Key == ConsoleKey.UpArrow) selected = (selected + choices.Length - 1) % choices.Length;
    else if (key.Key == ConsoleKey.DownArrow) selected = (selected + 1) % choices.Length;
    else if (key.Key == ConsoleKey.Enter) break;
    else if (key.Key == ConsoleKey.Escape) { selected = -1; break; }
}

Console.CursorVisible = true;
Console.WriteLine(selected >= 0 ? $"Enjoy your {choices[selected]}!" : "Maybe later.");
`;

  files['examples/shapes/Program.cs'] = `// A program in several files. Shape.cs has no top-level statements, so it is
// compiled together with this file: press F5 here, or in the terminal:
//     cd examples/shapes
//     dotnet run

List<Shape> shapes = [new Circle(1.5), new Rectangle(2, 3), new Square(4)];

foreach (var shape in shapes)
{
    Console.WriteLine($"{shape.Name,-10} area {shape.Area(),8:F2}");
}

var biggest = shapes.MaxBy(s => s.Area())!;
Console.WriteLine($"The biggest is the {biggest.Name.ToLower()}.");
`;

  files['examples/shapes/Shape.cs'] = `// Classes and records used by Program.cs.

public abstract record Shape(string Name)
{
    public abstract double Area();
}

public record Circle(double Radius) : Shape("Circle")
{
    public override double Area() => Math.PI * Radius * Radius;
}

public record Rectangle(double Width, double Height) : Shape("Rectangle")
{
    public override double Area() => Width * Height;
}

public record Square(double Side) : Shape("Square")
{
    public override double Area() => Side * Side;
}
`;

  files['examples/stats/Stats.cs'] = `// Small helper functions, used by StatsTests.cs.
// Run the tests from the terminal with:  dotnet test examples/stats

public static class Stats
{
    /// <summary>Average of a list of numbers.</summary>
    public static double Mean(IReadOnlyList<double> numbers)
    {
        if (numbers.Count == 0) throw new ArgumentException("Mean() of an empty list");
        return numbers.Sum() / numbers.Count;
    }

    /// <summary>Middle value of a list of numbers.</summary>
    public static double Median(IReadOnlyList<double> numbers)
    {
        var ordered = numbers.Order().ToList();
        int middle = ordered.Count / 2;
        return ordered.Count % 2 == 1 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
    }
}
`;

  files['examples/stats/StatsTests.cs'] = `// Tests in xUnit style. Run them from the terminal with:  dotnet test examples/stats
using Xunit;

public class StatsTests
{
    [Fact]
    public void Mean_of_three_numbers() => Assert.Equal(4, Stats.Mean([2, 4, 6]));

    [Fact]
    public void Median_odd() => Assert.Equal(3, Stats.Median([5, 1, 3]));

    [Theory]
    [InlineData(new double[] { 4, 1, 3, 2 }, 2.5)]
    [InlineData(new double[] { 10, 20 }, 15)]
    public void Median_even(double[] numbers, double expected) => Assert.Equal(expected, Stats.Median(numbers));

    [Fact]
    public void Mean_of_nothing_throws() => Assert.Throws<ArgumentException>(() => Stats.Mean([]));
}
`;

  files['examples/sales_report.cs'] = `// LINQ over a CSV file, with command-line arguments.
// Run it from the terminal:   dotnet run examples/sales_report.cs Lagos

var state = args.Length > 0 ? args[0] : "Lagos";

var customers = File.ReadLines("data/customers.csv")
    .Skip(1)                                   // the header row
    .Select(line => line.Split(','))
    .Select(f => new { City = f[4], State = f[5] })
    .Where(c => c.State == state)
    .ToList();

Console.WriteLine($"{customers.Count} customers in {state}");
foreach (var city in customers.GroupBy(c => c.City).OrderByDescending(g => g.Count()))
{
    Console.WriteLine($"  {city.Key,-15} {city.Count()}");
}
`;

  files['examples/xaml/MainWindow.xaml'] = `<!-- XAML practice: change anything and the preview on the right redraws.
     WPF-style XAML, drawn by OpenSilver. Code-behind (Click handlers) doesn't run here. -->
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Naija Mart" Background="#FFF8E7">
    <Grid Margin="20">
        <Grid.RowDefinitions>
            <RowDefinition Height="Auto" />
            <RowDefinition Height="*" />
            <RowDefinition Height="Auto" />
        </Grid.RowDefinitions>

        <TextBlock Text="Naija Mart" FontSize="28" FontWeight="Bold" Foreground="#2E7D32" />

        <StackPanel Grid.Row="1" Margin="0,16,0,0">
            <TextBlock Text="Customer name" />
            <TextBox x:Name="NameBox" Text="Ada" Width="240" HorizontalAlignment="Left" Margin="0,4,0,12" />
            <CheckBox Content="Deliver to my address" IsChecked="True" />
            <TextBlock Text="{Binding Text, ElementName=NameBox, StringFormat='Hello, {0}!'}" Margin="0,12,0,0" FontSize="16" />
        </StackPanel>

        <StackPanel Grid.Row="2" Orientation="Horizontal" HorizontalAlignment="Right">
            <Button Content="Cancel" Width="90" Margin="0,0,8,0" />
            <Button Content="Place order" Width="110" FontWeight="Bold" />
        </StackPanel>
    </Grid>
</Window>
`;

  files['examples/revenue.cs'] = `// Revenue per product category: joining two CSV files with LINQ.
// Run it with F5.

var products = File.ReadLines("data/products.csv").Skip(1)
    .Select(l => l.Split(','))
    .ToDictionary(f => int.Parse(f[0]), f => f[2]); // product_id -> category

var revenue = File.ReadLines("data/order_items.csv").Skip(1)
    .Select(l => l.Split(','))
    .Select(f => new { Category = products[int.Parse(f[2])], Amount = int.Parse(f[3]) * decimal.Parse(f[4]) })
    .GroupBy(x => x.Category)
    .Select(g => (Category: g.Key, Total: g.Sum(x => x.Amount)))
    .OrderByDescending(x => x.Total)
    .ToList();

var widest = revenue.Max(r => r.Total);
foreach (var (category, total) in revenue)
{
    var bar = new string('#', (int)(30 * total / widest));
    Console.ForegroundColor = ConsoleColor.Cyan;
    Console.Write($"{category,-16} ");
    Console.ResetColor();
    Console.WriteLine($"{bar} {total:N0} naira");
}
`;
  return files;
}
