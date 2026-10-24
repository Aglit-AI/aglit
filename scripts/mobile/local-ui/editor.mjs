import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightSpecialChars, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, deleteCharBackward, deleteCharForward, cursorCharLeft, cursorCharRight, cursorLineUp, cursorLineDown, selectAll, insertNewlineAndIndent } from '@codemirror/commands';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { html } from '@codemirror/lang-html';
import { json } from '@codemirror/lang-json';

const token = window.__AGLIT_RENDERER_TOKEN__, editable = new Compartment(), language = new Compartment();
let applying = false, currentLanguage = '';
const post = payload => window.ReactNativeWebView.postMessage(JSON.stringify({ version: 1, token, ...payload }));
const editor = new EditorView({ parent: document.getElementById('root'), state: EditorState.create({
  extensions: [lineNumbers(), highlightActiveLine(), highlightSpecialChars(), drawSelection(), history(), syntaxHighlighting(defaultHighlightStyle),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]), language.of([]),
    editable.of([EditorState.readOnly.of(false), EditorView.editable.of(true)]),
    EditorState.changeFilter.of(transaction => transaction.newDoc.length <= 262144),
    EditorView.contentAttributes.of({ 'aria-label': 'File contents', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }),
    EditorView.theme({ '&': { height: '100%', fontSize: '14px' }, '.cm-scroller': { overflow: 'auto', fontFamily: 'ui-monospace, Menlo, monospace' },
      '.cm-content': { minHeight: '100%', padding: '12px 0' }, '.cm-gutters': { backgroundColor: '#f8fafc', color: '#64748b', borderRight: '1px solid #e2e8f0' } }),
    EditorView.updateListener.of(update => { if (update.docChanged && !applying) post({ type: 'change', value: editor.state.doc.toString() }); }),
  ],
}) });
window.__aglitRendererReceive = message => {
  if (message?.token !== token) return;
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
