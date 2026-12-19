// Monaco (VS Code's editor) set up for csharpcode: themes matching dbify, and
// IntelliSense, live errors and formatting from Roslyn (the C# compiler's own
// IDE services) running in the C# worker.
import * as monaco from './monaco';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker&inline';
import { dotnet } from '../dotnet/client';

export { monaco };

(self as any).MonacoEnvironment = { getWorker: () => new EditorWorker() };

monaco.editor.defineTheme('csharpcode-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'keyword', foreground: 'c792ea', fontStyle: 'bold' },
    { token: 'string', foreground: 'c3e88d' },
    { token: 'number', foreground: 'f78c6c' },
    { token: 'comment', foreground: '6b7689', fontStyle: 'italic' },
    { token: 'type', foreground: 'ffcb6b' },
    { token: 'delimiter', foreground: '89ddff' },
  ],
  colors: {
    'editor.background': '#1b1f27',
    'editor.lineHighlightBackground': '#222733',
    'editor.selectionBackground': '#2f4a73',
    'editorCursor.foreground': '#4f9cf7',
    'editorLineNumber.foreground': '#4b5466',
    'editorLineNumber.activeForeground': '#a3abba',
    'editorWidget.background': '#20242d',
    'editorSuggestWidget.background': '#20242d',
    'editorSuggestWidget.selectedBackground': '#2f4a73',
    'editorHoverWidget.background': '#20242d',
    'editorGutter.background': '#1b1f27',
  },
});
monaco.editor.defineTheme('csharpcode-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'keyword', foreground: '7c3aed', fontStyle: 'bold' },
    { token: 'string', foreground: '15803d' },
    { token: 'number', foreground: 'c2410c' },
    { token: 'comment', foreground: '8a94a6', fontStyle: 'italic' },
  ],
  colors: { 'editor.background': '#ffffff', 'editor.lineHighlightBackground': '#f3f6fb', 'editorCursor.foreground': '#2f7fe0' },
});

/** Set by the app: IntelliSense pauses while a program is running. */
export const editorState = { busy: false };

const K = monaco.languages.CompletionItemKind;
const KIND: Record<string, monaco.languages.CompletionItemKind> = {
  Class: K.Class,
  Structure: K.Struct,
  Interface: K.Interface,
  Enum: K.Enum,
  EnumMember: K.EnumMember,
  Delegate: K.Function,
  Method: K.Method,
  ExtensionMethod: K.Method,
  Property: K.Property,
  Field: K.Field,
  Event: K.Event,
  Local: K.Variable,
  Parameter: K.Variable,
  RangeVariable: K.Variable,
  Keyword: K.Keyword,
  Namespace: K.Module,
  Constant: K.Constant,
  TypeParameter: K.TypeParameter,
  Snippet: K.Snippet,
};

const ready = () => dotnet.ready;
const pathOf = (model: monaco.editor.ITextModel) => model.uri.path;

monaco.languages.registerCompletionItemProvider('csharp', {
  triggerCharacters: ['.', ' ', '<', '(', '[', '#', '"', ':'],
  async provideCompletionItems(model, position, context) {
    if (editorState.busy) return { suggestions: [] };
    // A space only opens the list after words like "new" or "override".
    if (context.triggerCharacter === ' ' && !/\b(new|override|is|as|using|case|throw|return|in|of|out|ref|await)\s$/.test(model.getLineContent(position.lineNumber).slice(0, position.column - 1))) {
      return { suggestions: [] };
    }
    await ready();
    const r: {
      start: { line: number; column: number };
      end: { line: number; column: number };
      items: { label: string; kind: string; insert: string; filter: string; sort: string; detail: string; preselect: boolean; i: number }[];
    } = await dotnet.call('complete', pathOf(model), model.getValue(), position.lineNumber, position.column - 1);
    if (!r?.items) return { suggestions: [] };
    const range = new monaco.Range(r.start.line, r.start.column, Math.max(r.end.line, position.lineNumber), Math.max(r.end.column, r.start.line === position.lineNumber ? position.column : 1));
    return {
      suggestions: r.items.map((c) => ({
        label: { label: c.label, description: c.detail || undefined },
        kind: KIND[c.kind] ?? K.Text,
        insertText: c.insert,
        filterText: c.filter,
        sortText: c.sort,
        preselect: c.preselect,
        range,
        // Roslyn's index, to fetch the docs lazily.
        _i: c.i,
      })) as monaco.languages.CompletionItem[],
    };
  },
  async resolveCompletionItem(item) {
    if (editorState.busy) return item;
    const d: { signature?: string; doc?: string } = await dotnet.call('completionDoc', (item as any)._i);
    if (d.signature) item.detail = d.signature;
    if (d.doc) item.documentation = { value: d.doc };
    return item;
  },
});

monaco.languages.registerHoverProvider('csharp', {
  async provideHover(model, position) {
    if (editorState.busy) return null;
    await ready();
    const h = await dotnet.call('hover', pathOf(model), model.getValue(), position.lineNumber, position.column - 1);
    if (!h) return null;
    const contents: monaco.IMarkdownString[] = [{ value: '```csharp\n' + h.signature + '\n```' }];
    if (h.doc) contents.push({ value: h.doc });
    return { contents, range: new monaco.Range(h.start.line, h.start.column, h.end.line, h.end.column) };
  },
});

monaco.languages.registerSignatureHelpProvider('csharp', {
  signatureHelpTriggerCharacters: ['(', ',', '['],
  signatureHelpRetriggerCharacters: [','],
  async provideSignatureHelp(model, position) {
    if (editorState.busy) return null;
    await ready();
    const sigs: { label: string; params: string[]; index: number; doc: string }[] = await dotnet.call('signatures', pathOf(model), model.getValue(), position.lineNumber, position.column - 1);
    if (!sigs.length) return null;
    return {
      value: {
        signatures: sigs.map((s) => ({ label: s.label, parameters: s.params.map((p) => ({ label: p })), documentation: s.doc || undefined })),
        activeSignature: 0,
        activeParameter: sigs[0].index,
      },
      dispose() {},
    };
  },
});

/** Opens a file in csharpcode when "Go to definition" points at another workspace file. */
export const navigation = { open: (_path: string, _line: number, _col: number) => {} };

monaco.languages.registerDefinitionProvider('csharp', {
  async provideDefinition(model, position) {
    if (editorState.busy) return null;
    await ready();
    const path = pathOf(model);
    const d = await dotnet.call('definition', path, model.getValue(), position.lineNumber, position.column - 1);
    if (!d) return null;
    const uri = d.path === path ? model.uri : monaco.Uri.file(d.path);
    if (d.path !== path && !monaco.editor.getModel(uri)) navigation.open(d.path, d.line, d.column + 1);
    return { uri, range: new monaco.Range(d.line, d.column + 1, d.line, d.column + 1) };
  },
});

/* ---------------- live errors and formatting ---------------- */

export interface Problem {
  line: number;
  column: number;
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

export async function lint(model: monaco.editor.ITextModel): Promise<Problem[]> {
  if (model.getLanguageId() !== 'csharp' || editorState.busy) return [];
  await ready();
  let diags: { line: number; column: number; endLine: number; endColumn: number; code: string; message: string; severity: 'error' | 'warning'; unnecessary: boolean }[];
  try {
    diags = await dotnet.call('diagnostics', pathOf(model), model.getValue());
  } catch {
    return [];
  }
  if (model.isDisposed()) return [];
  const markers: monaco.editor.IMarkerData[] = diags.map((d) => ({
    startLineNumber: d.line,
    startColumn: d.column,
    endLineNumber: d.endLine,
    endColumn: d.endColumn === d.column && d.endLine === d.line ? d.column + 1 : d.endColumn,
    message: d.message,
    code: d.code,
    source: 'C#',
    severity: d.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
    tags: d.unnecessary ? [monaco.MarkerTag.Unnecessary] : undefined,
  }));
  monaco.editor.setModelMarkers(model, 'csharp', markers);
  return diags.map((d) => ({ line: d.line, column: d.column, code: d.code, message: d.message, severity: d.severity }));
}

export async function formatCSharp(path: string, code: string): Promise<string> {
  await ready();
  return dotnet.call('format', path, code);
}

monaco.languages.registerDocumentFormattingEditProvider('csharp', {
  async provideDocumentFormattingEdits(model) {
    try {
      const text = await formatCSharp(pathOf(model), model.getValue());
      return [{ range: model.getFullModelRange(), text }];
    } catch {
      return [];
    }
  },
});

export function languageFor(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return (
    ({ cs: 'csharp', csx: 'csharp', csproj: 'xml', props: 'xml', targets: 'xml', xml: 'xml', xaml: 'xml', config: 'xml', md: 'markdown', cfg: 'ini', ini: 'ini', toml: 'ini', sh: 'shell', yml: 'yaml', yaml: 'yaml' } as Record<string, string>)[ext] ??
    'plaintext'
  );
}
