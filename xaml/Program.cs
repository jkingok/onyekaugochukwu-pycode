using System;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Rendering;
using Microsoft.AspNetCore.Components.WebAssembly.Hosting;
using Microsoft.JSInterop;
using OpenSilver.WebAssembly;

namespace XamlPreview
{
    public static class Program
    {
        public static async Task Main(string[] args)
        {
            var builder = WebAssemblyHostBuilder.CreateDefault(args);
            builder.RootComponents.Add<Root>("#app");
            await builder.Build().RunAsync();
        }
    }

    /// <summary>Blazor's only job: start the OpenSilver application.</summary>
    public class Root : ComponentBase
    {
        protected override void BuildRenderTree(RenderTreeBuilder builder) { }
        protected override Task OnInitializedAsync() => Runner.RunApplicationAsync<App>();
    }

    /// <summary>Shows whatever XAML the page sends to <see cref="Render"/>.</summary>
    public sealed class App : Application
    {
        static readonly ContentControl Shown = new ContentControl
        {
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            VerticalContentAlignment = VerticalAlignment.Stretch,
        };

        public App()
        {
            RootVisual = Shown;
            Startup += (_, _) => JS("xamlPreviewReady");
        }

        static void JS(string fn) => OpenSilver.Interop.ExecuteJavaScriptVoid("window." + fn + " && window." + fn + "()");

        /// <summary>Called from index.html with the editor's text. Returns "" or the parse error.</summary>
        [JSInvokable]
        public static string Render(string xaml)
        {
            try
            {
                object root = XamlReader.Load(xaml);
                // A Window, like a WPF MainWindow.xaml, can't sit inside another element: show its content.
                if (root is Window window)
                {
                    object content = window.Content;
                    window.Content = null;
                    var border = new Border { Background = window.Background, Child = content as UIElement };
                    // Keep the Window's x:Names, so {Binding ElementName=...} still finds them.
                    NameScope.SetNameScope(border, NameScope.GetNameScope(window));
                    root = border;
                }
                Shown.Content = root;
                return "";
            }
            catch (Exception e)
            {
                // Keep showing the last good XAML while the student is mid-edit; the editor shows the error.
                return e.Message;
            }
        }
    }
}
