import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';

const token = window.__AGLIT_RENDERER_TOKEN__;
const terminal = new Terminal({
  disableStdin: false, convertEol: true, cursorBlink: true, scrollback: 2000,
  screenReaderMode: true, fontSize: 13, fontFamily: 'ui-monospace, Menlo, monospace',
  theme: { background: '#111827', foreground: '#e2e8f0', selectionBackground: '#475569' },
});
const fit = new FitAddon(); terminal.loadAddon(fit);
terminal.open(document.getElementById('root'));
new ResizeObserver(() => { if (document.documentElement.clientWidth > 0) fit.fit(); }).observe(document.getElementById('root'));
terminal.onData(value => {
  if (value.length <= 8192) window.ReactNativeWebView.postMessage(JSON.stringify({ version: 1, token, type: 'change', value }));
});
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
  if (message.type === 'focus') { terminal.focus(); return; }
  if (message.type !== 'render' || typeof message.text !== 'string' || message.text.length > 64000) return;
  requested = message.text; render();
};
window.ReactNativeWebView.postMessage(JSON.stringify({ version: 1, token, type: 'ready' }));
