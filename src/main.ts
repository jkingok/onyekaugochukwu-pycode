import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import { app } from './state.svelte';
import { dotnet } from './dotnet/client';
import { navigation } from './editor/setup';
import { revealers } from './editor/models';
import { terminal } from './terminal/instance';

document.documentElement.dataset.theme = app.settings.theme;
navigation.open = (path, line, column) => {
  app.open(path);
  setTimeout(() => revealers.get(path)?.(line, column), 300);
};
mount(App, { target: document.getElementById('app')! });
app.start();

// Hosted build: the service worker makes csharpcode work offline and enables
// Console.ReadLine / ReadKey and clean Ctrl+C (it marks the page cross-origin isolated).
if (import.meta.env.MODE !== 'single' && 'serviceWorker' in navigator && location.protocol.startsWith('http') && !import.meta.env.DEV) {
  navigator.serviceWorker.register('./sw.js').then(() => {
    // First visit: reload once so the page is served by the service worker.
    if (!crossOriginIsolated && !sessionStorage.getItem('csharpcode:coi-reload')) {
      navigator.serviceWorker.ready.then(() => {
        sessionStorage.setItem('csharpcode:coi-reload', '1');
        location.reload();
      });
    }
  }).catch(() => {});
}

// Used by the automated tests and handy in the browser console.
(window as any).csharpcode = { app, dotnet, terminal };
