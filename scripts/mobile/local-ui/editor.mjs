import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightSpecialChars, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, deleteCharBackward, deleteCharForward, cursorCharLeft, cursorCharRight, cursorLineUp, cursorLineDown, selectAll, insertNewlineAndIndent } from '@codemirror/commands';
import { syntaxHighlighting, defaultHighlightStyle, HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { html } from '@codemirror/lang-html';
import { json } from '@codemirror/lang-json';

const token = window.__AGLIT_RENDERER_TOKEN__, editable = new Compartment(), language = new Compartment();
const appearance = new Compartment();
const darkHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.operator, tags.atom, tags.bool], color: 'var(--accent)' },
  { tag: [tags.string, tags.regexp, tags.url], color: 'var(--success)' },
  { tag: [tags.number, tags.constant(tags.name)], color: 'var(--warning)' },
  { tag: tags.comment, color: 'var(--secondary)' },
  { tag: tags.invalid, color: 'var(--danger)' },
]);
const appearanceExtensions = dark => [
  syntaxHighlighting(dark ? darkHighlight : defaultHighlightStyle),
  EditorView.theme({}, { dark }),
];
let applying = false, currentLanguage = '';
const post = payload => window.ReactNativeWebView.postMessage(JSON.stringify({ version: 1, token, ...payload }));
const editor = new EditorView({ parent: document.getElementById('root'), state: EditorState.create({
  extensions: [lineNumbers(), highlightActiveLine(), highlightSpecialChars(), drawSelection(), history(), appearance.of(appearanceExtensions(false)),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]), language.of([]),
    editable.of([EditorState.readOnly.of(false), EditorView.editable.of(true)]),
    EditorState.changeFilter.of(transaction => transaction.newDoc.length <= 262144),
    EditorView.contentAttributes.of({ 'aria-label': 'File contents', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }),
    EditorView.theme({ '&': { height: '100%', fontSize: '14px', backgroundColor: 'var(--canvas)', color: 'var(--text)' }, '.cm-scroller': { overflow: 'auto', fontFamily: 'ui-monospace, Menlo, monospace' },
      '.cm-content': { minHeight: '100%', padding: '12px 0', caretColor: 'var(--text)' }, '.cm-cursor': { borderLeftColor: 'var(--text)' },
      '.cm-gutters': { backgroundColor: 'var(--raised)', color: 'var(--secondary)', borderRight: '1px solid var(--border)' } }),
    EditorView.updateListener.of(update => { if (update.docChanged && !applying) post({ type: 'change', value: editor.state.doc.toString() }); }),
  ],
}) });
window.__aglitRendererReceive = message => {
  if (message?.token !== token) return;
  if (message.type === 'appearance') {
    const style = document.documentElement.style;
    style.colorScheme = message.dark ? 'dark' : 'light';
    for (const [name, color] of Object.entries(message.colors)) style.setProperty(`--${name}`, color);
    editor.dispatch({ effects: appearance.reconfigure(appearanceExtensions(message.dark)) });
    return;
  }
  if (message.type === 'read' && typeof message.id === 'string') { post({ type: 'value', id: message.id, value: editor.state.doc.toString() }); return; }
  if (message.type === 'focus') { editor.focus(); return; }
  // Closed commands act only on this editor's existing selection, never arbitrary JS.
  if (message.type === 'insert' || message.type === 'key') {
    if (editor.state.readOnly) return;
    if (message.type === 'insert' && typeof message.text === 'string' && message.text.length <= 8192) {
      editor.dispatch(editor.state.replaceSelection(message.text));
    } else if (message.type === 'key') {
      const commands = { backspace: deleteCharBackward, delete: deleteCharForward, arrowleft: cursorCharLeft, arrowright: cursorCharRight,
        arrowup: cursorLineUp, arrowdown: cursorLineDown, selectall: selectAll, enter: insertNewlineAndIndent, return: insertNewlineAndIndent };
      if (Object.hasOwn(commands, message.key)) commands[message.key](editor);
      else if (message.key === 'tab') editor.dispatch(editor.state.replaceSelection('  '));
    }
    return;
  }
  if (message.type !== 'render' || typeof message.value !== 'string' || message.value.length > 262144) return;
  applying = true;
  try {
    const effects = [editable.reconfigure([EditorState.readOnly.of(Boolean(message.readOnly)), EditorView.editable.of(!message.readOnly)])];
    const extension = /\.[cm]?[jt]sx?$/i.test(message.filename) ? 'javascript' : /\.html?$/i.test(message.filename) ? 'html' : /\.json$/i.test(message.filename) ? 'json' : '';
    if (extension !== currentLanguage) { effects.push(language.reconfigure(extension === 'javascript' ? javascript({ typescript: /\.[cm]?tsx?$/i.test(message.filename), jsx: /x$/i.test(message.filename) }) : extension === 'html' ? html() : extension === 'json' ? json() : [])); currentLanguage = extension; }
    const changed = editor.state.doc.toString() !== message.value;
    editor.dispatch({ ...(changed ? { changes: { from: 0, to: editor.state.doc.length, insert: message.value } } : {}), effects });
  } finally { applying = false; }
};
post({ type: 'ready' });
