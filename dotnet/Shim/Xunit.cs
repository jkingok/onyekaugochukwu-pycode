// A small, xUnit-compatible test library for `dotnet test` in csharpcode.
// Tests written with it ([Fact], [Theory], [InlineData], Assert.Equal…) also
// compile against the real xUnit, so they keep working in Visual Studio.
#nullable enable
using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;

namespace Xunit
{
    /// <summary>Marks a method as a test.</summary>
    [AttributeUsage(AttributeTargets.Method)]
    public class FactAttribute : Attribute
    {
        /// <summary>Set to a reason to skip the test.</summary>
        public string? Skip { get; set; }
        public string? DisplayName { get; set; }
    }

    /// <summary>Marks a method as a test that runs once for each [InlineData].</summary>
    [AttributeUsage(AttributeTargets.Method)]
    public class TheoryAttribute : FactAttribute { }

    /// <summary>One set of arguments for a [Theory].</summary>
    [AttributeUsage(AttributeTargets.Method, AllowMultiple = true)]
    public sealed class InlineDataAttribute : Attribute
    {
        public InlineDataAttribute(params object?[]? data) => Data = data ?? [null];
        public object?[] Data { get; }
    }

    /// <summary>Thrown when an assertion fails.</summary>
    public class XunitException : Exception
    {
        public XunitException(string message) : base(message) { }
    }

    /// <summary>Checks used in tests. Each throws when the check fails.</summary>
    public static class Assert
    {
        private static string Show(object? v) => v switch
        {
            null => "null",
            string s => "\"" + s + "\"",
            char c => "'" + c + "'",
            IEnumerable e => "[" + string.Join(", ", e.Cast<object?>().Select(Show)) + "]",
            _ => v.ToString() ?? "",
        };

        private static XunitException Fail(string what, object? expected, object? actual) =>
            new($"Assert.{what}() Failure\nExpected: {Show(expected)}\nActual:   {Show(actual)}");

        public static void Equal<T>(T expected, T actual)
        {
            if (expected is IEnumerable ee && actual is IEnumerable ae && expected is not string)
            {
                if (!ee.Cast<object?>().SequenceEqual(ae.Cast<object?>())) throw Fail("Equal", expected, actual);
                return;
            }
            if (!EqualityComparer<T>.Default.Equals(expected, actual)) throw Fail("Equal", expected, actual);
        }

        public static void Equal(double expected, double actual, int precision)
        {
            if (Math.Round(expected, precision) != Math.Round(actual, precision)) throw Fail("Equal", expected, actual);
        }

        public static void Equal(double expected, double actual, double tolerance)
        {
            if (Math.Abs(expected - actual) > tolerance) throw Fail("Equal", expected, actual);
        }

        public static void NotEqual<T>(T expected, T actual)
        {
            if (EqualityComparer<T>.Default.Equals(expected, actual)) throw new XunitException($"Assert.NotEqual() Failure\nBoth are: {Show(actual)}");
        }

        public static void True(bool condition, string? userMessage = null)
        {
            if (!condition) throw new XunitException(userMessage ?? "Assert.True() Failure\nExpected: True\nActual:   False");
        }

        public static void False(bool condition, string? userMessage = null)
        {
            if (condition) throw new XunitException(userMessage ?? "Assert.False() Failure\nExpected: False\nActual:   True");
        }

        public static void Null(object? value)
        {
            if (value is not null) throw Fail("Null", null, value);
        }

        public static void NotNull(object? value)
        {
            if (value is null) throw new XunitException("Assert.NotNull() Failure: Value is null");
        }

        public static void Same(object? expected, object? actual)
        {
            if (!ReferenceEquals(expected, actual)) throw Fail("Same", expected, actual);
        }

        public static void Empty(IEnumerable collection)
        {
            if (collection.Cast<object?>().Any()) throw new XunitException($"Assert.Empty() Failure: Collection was not empty\nCollection: {Show(collection)}");
        }

        public static void NotEmpty(IEnumerable collection)
        {
            if (!collection.Cast<object?>().Any()) throw new XunitException("Assert.NotEmpty() Failure: Collection was empty");
        }

        public static T Single<T>(IEnumerable<T> collection)
        {
            var list = collection.ToList();
            if (list.Count != 1) throw new XunitException($"Assert.Single() Failure: The collection contained {list.Count} items\nCollection: {Show(list)}");
            return list[0];
        }

        public static void Contains<T>(T expected, IEnumerable<T> collection)
        {
            if (!collection.Contains(expected)) throw new XunitException($"Assert.Contains() Failure: Item not found in collection\nCollection: {Show(collection)}\nNot found:  {Show(expected)}");
        }

        public static void DoesNotContain<T>(T expected, IEnumerable<T> collection)
        {
            if (collection.Contains(expected)) throw new XunitException($"Assert.DoesNotContain() Failure: Item found in collection\nFound: {Show(expected)}");
        }

        public static void Contains(string expectedSubstring, string? actualString)
        {
            if (actualString is null || !actualString.Contains(expectedSubstring)) throw new XunitException($"Assert.Contains() Failure: Sub-string not found\nString:    {Show(actualString)}\nNot found: {Show(expectedSubstring)}");
        }

        public static void StartsWith(string expectedStart, string? actualString)
        {
            if (actualString is null || !actualString.StartsWith(expectedStart)) throw Fail("StartsWith", expectedStart, actualString);
        }

        public static void InRange<T>(T actual, T low, T high) where T : IComparable<T>
        {
            if (actual.CompareTo(low) < 0 || actual.CompareTo(high) > 0) throw new XunitException($"Assert.InRange() Failure: Value not in range\nRange:  ({low} - {high})\nActual: {actual}");
        }

        public static T IsType<T>(object? value)
        {
            if (value is null || value.GetType() != typeof(T)) throw Fail("IsType", typeof(T).Name, value?.GetType().Name);
            return (T)value;
        }

        public static T IsAssignableFrom<T>(object? value)
        {
            if (value is not T t) throw Fail("IsAssignableFrom", typeof(T).Name, value?.GetType().Name);
            return t;
        }

        public static T Throws<T>(Action testCode) where T : Exception
        {
            try
            {
                testCode();
            }
            catch (Exception e)
            {
                if (e.GetType() == typeof(T)) return (T)e;
                throw new XunitException($"Assert.Throws() Failure: Exception type was not an exact match\nExpected: typeof({typeof(T).FullName})\nActual:   typeof({e.GetType().FullName})");
            }
            throw new XunitException($"Assert.Throws() Failure: No exception was thrown\nExpected: typeof({typeof(T).FullName})");
        }

        public static T Throws<T>(Func<object?> testCode) where T : Exception => Throws<T>(() => { testCode(); });

        public static T ThrowsAny<T>(Action testCode) where T : Exception
        {
            try
            {
                testCode();
            }
            catch (T e)
            {
                return e;
            }
            catch (Exception e)
            {
                throw new XunitException($"Assert.ThrowsAny() Failure: Exception type was not compatible\nExpected: typeof({typeof(T).FullName})\nActual:   typeof({e.GetType().FullName})");
            }
            throw new XunitException($"Assert.ThrowsAny() Failure: No exception was thrown\nExpected: typeof({typeof(T).FullName})");
        }

        public static async Task<T> ThrowsAsync<T>(Func<Task> testCode) where T : Exception
        {
            try
            {
                await testCode();
            }
            catch (Exception e)
            {
                if (e.GetType() == typeof(T)) return (T)e;
                throw new XunitException($"Assert.ThrowsAsync() Failure: Exception type was not an exact match\nExpected: typeof({typeof(T).FullName})\nActual:   typeof({e.GetType().FullName})");
            }
            throw new XunitException($"Assert.ThrowsAsync() Failure: No exception was thrown\nExpected: typeof({typeof(T).FullName})");
        }

        public static void Fail(string message) => throw new XunitException(message);
    }
}
