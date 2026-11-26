import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';

const token = window.__AGLIT_RENDERER_TOKEN__;
const android = /Android/i.test(navigator.userAgent);
const terminal = new Terminal({
  disableStdin: android, convertEol: true, cursorBlink: true, scrollback: 2000,
  screenReaderMode: true, fontSize: 13, fontFamily: 'ui-monospace, Menlo, monospace',
});
const fit = new FitAddon(); terminal.loadAddon(fit);
terminal.open(document.getElementById('root'));
new ResizeObserver(() => { if (document.documentElement.clientWidth > 0) fit.fit(); }).observe(document.getElementById('root'));
const send = value => {
  if (value.length <= 8192) window.ReactNativeWebView.postMessage(JSON.stringify({ version: 1, token, type: 'change', value }));
};
terminal.onData(value => { if (!android) send(value); });
// Android IMEs replace composing words. Diff a dedicated input buffer instead
// of appending xterm's cumulative composition events to the native shell draft.
let focusInput = () => terminal.focus();
if (android) {
  const input = document.createElement('textarea');
  input.setAttribute('aria-label', 'Terminal command');
  input.autocapitalize = 'off'; input.autocomplete = 'off';
  input.setAttribute('autocorrect', 'off'); input.spellcheck = false;
  input.style.cssText = 'position:absolute;left:0;bottom:0;width:1px;height:1px;opacity:0;font-size:16px;';
  document.body.appendChild(input);
  const xtermInput = document.querySelector('.xterm-helper-textarea');
  if (xtermInput) xtermInput.disabled = true;
  let previousInput = '';
  const update = next => {
    let prefix = 0;
    while (prefix < previousInput.length && prefix < next.length && previousInput[prefix] === next[prefix]) prefix++;
    for (let index = prefix; index < previousInput.length; index++) send('\x7f');
    const added = next.slice(prefix); if (added) send(added);
    previousInput = next;
  };
  const enter = () => { input.value = ''; previousInput = ''; input.blur(); send('\r'); };
  input.addEventListener('input', () => {
    const value = input.value;
    const newline = value.search(/[\r\n]/);
    update((newline < 0 ? value : value.slice(0, newline)).slice(0, 8192));
    if (newline >= 0) enter();
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); enter(); }
    else if (event.ctrlKey && event.key.toLowerCase() === 'c') {
      event.preventDefault(); input.value = ''; previousInput = ''; send('\x03');
    }
  });
  focusInput = () => input.focus({ preventScroll: true });
  document.getElementById('root').addEventListener('pointerup', focusInput);
  document.getElementById('root').addEventListener('touchend', focusInput);
}
let previous = '', requested = '', writing = false;
function render() {
  if (writing || requested === previous) return;
  writing = true;
  const text = requested;
  const complete = () => { previous = text; writing = false; render(); };
  if (text.startsWith(previous)) terminal.write(text.slice(previous.length), complete);
  else terminal.write('', () => { terminal.reset(); terminal.write(text, complete); });
}
window.__aglitRendererReceive = message => {
  if (message?.token !== token) return;
  if (message.type === 'appearance') {
    const { canvas, text, selection } = message.colors;
    document.documentElement.style.colorScheme = message.dark ? 'dark' : 'light';
    document.documentElement.style.setProperty('--canvas', canvas);
    terminal.options.theme = { background: canvas, foreground: text, cursor: text, cursorAccent: canvas, selectionBackground: selection };
    return;
  }
  if (message.type === 'focus') { focusInput(); return; }
  if (message.type !== 'render' || typeof message.text !== 'string' || message.text.length > 64000) return;
  requested = message.text; render();
};
window.ReactNativeWebView.postMessage(JSON.stringify({ version: 1, token, type: 'ready' }));
