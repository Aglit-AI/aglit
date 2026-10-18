/** Lightweight shared components for nonce-protected administration pages. */
export function managementComponents() {
  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const append = (parent: Node, ...children: (Node | string)[]) => {
    for (const child of children) parent.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  };
  const actionButton = (label: string, run: () => Promise<unknown>, options: {
    before?: () => void;
    onError?: (error: unknown) => void;
  } = {}) => {
    const button = element('button', label); button.type = 'button';
    button.onclick = async () => {
      button.disabled = true;
      try { options.before?.(); await run(); }
      catch (error) { options.onError?.(error); }
      finally { button.disabled = false; }
    };
    return button;
  };
  const dialogFrame = (title: string) => {
    const dialog = element('dialog'), content = element('div', undefined, 'dialog-content');
    append(content, element('h2', title)); append(dialog, content);
    return { dialog, content };
  };
  const dialogActions = (...buttons: HTMLElement[]) => {
    const footer = element('div', undefined, 'dialog-footer'); append(footer, ...buttons); return footer;
  };
  const confirmDialog = (title: string, detail: HTMLElement, submitLabel: string): Promise<boolean> => new Promise(resolve => {
    const { dialog, content } = dialogFrame(title);
    const cancel = element('button', 'Cancel'), submit = element('button', submitLabel, 'primary');
    cancel.type = submit.type = 'button';
    let accepted = false;
    cancel.onclick = () => dialog.close();
    submit.onclick = () => { accepted = true; dialog.close(); };
    append(content, detail, dialogActions(cancel, submit)); append(document.body, dialog);
    dialog.addEventListener('close', () => { dialog.remove(); resolve(accepted); }, { once: true });
    dialog.showModal(); cancel.focus();
  });
  const statusBadge = (text: string, className = 'status') => element('span', text, className);
  return { element, append, actionButton, dialogFrame, dialogActions, confirmDialog, statusBadge };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);

/** HTML fragments and scripts are authored application code, never request or API data. */
export function managementDocument(nonce: string, options: {
  title: string;
  eyebrow: string;
  headingHtml: string;
  descriptionHtml: string;
  refreshHtml: string;
  bodyHtml: string;
  beforeMessageHtml?: string;
  bodyClass?: string;
  style?: string;
  script: string;
  initialStatus?: string;
}) {
  const attribute = escapeHtml(nonce);
  const script = options.script.replace(/<\/script/gi, '<\\/script');
  const style = (managementStyle + (options.style ?? '')).replace(/<\/style/gi, '<\\/style');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(options.title)}</title><style nonce="${attribute}">${style}</style></head><body class="${escapeHtml(options.bodyClass ?? '')}"><main><header><div><div class="eyebrow">${escapeHtml(options.eyebrow)}</div><h1>${options.headingHtml}</h1><p class="muted">${options.descriptionHtml}</p></div><div class="refresh-tools"><span id="sync-state" class="sync-state" role="status">${escapeHtml(options.initialStatus ?? '')}</span>${options.refreshHtml}</div></header>${options.beforeMessageHtml ?? ''}<p id="message" role="status"></p>${options.bodyHtml}</main><script nonce="${attribute}">${script}</script></body></html>`;
}

// Populated from the existing administration theme; app-specific layout stays with each app.
export const managementStyle = "\n:root{color-scheme:light;--ink:#181818;--muted:#606060;--line:#e3e3e3;--accent:#222222;--soft:#fafafa}\n*{box-sizing:border-box}body{margin:0;background:var(--soft);color:var(--ink);font:13px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}main{max-width:1520px;margin:auto;padding:32px}header{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:24px}h1{font-size:28px;letter-spacing:-.8px;margin:7px 0}h2{font-size:18px;margin:0}h3{font-size:13px;margin:0}p{line-height:1.55}small,.muted{font-size:12px;color:var(--muted)}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}button,select,input{max-width:100%;font:inherit;border:1px solid #cfcfcf;background:#fff;color:var(--ink);border-radius:8px;padding:8px 11px;min-height:36px}button{cursor:pointer;margin:4px 5px 4px 0;font-weight:550}button:hover{background:#f5f5f5;border-color:#a0a0a0}button:disabled{color:#737373;background:#f5f5f5;border-color:var(--line);cursor:default;opacity:.8}button.primary{background:var(--accent);color:white;border-color:var(--accent)}button.primary:hover{background:#111111}button.primary:disabled{background:#e5e5e5;color:#737373;border-color:var(--line)}:focus-visible{outline:3px solid #555555;outline-offset:3px}summary{cursor:pointer}summary:hover{color:var(--accent)}[hidden]{display:none!important}.eyebrow{font-size:10px;letter-spacing:1.5px;font-weight:700;text-transform:uppercase;color:var(--accent)}header p{margin:0}.refresh-tools{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:flex-end}.sync-state{font-size:11px;color:var(--muted)}.sync-state[data-state=error]{color:#222;font-weight:600}.mono{font:11px ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}.back{display:inline-block;margin:4px 0 20px;font-size:12px}dialog{width:calc(100% - 32px);max-width:660px;max-height:90vh;border:1px solid var(--line);border-radius:16px;padding:0;box-shadow:0 20px 90px #00000040;color:var(--ink)}dialog::backdrop{background:#0000005c}.dialog-content{padding:26px}.dialog-content h3{margin:20px 0 10px}.dialog-content textarea{width:100%;border:1px solid #cfcfcf;border-radius:8px;padding:12px;resize:vertical;font:12px ui-monospace,monospace}.dialog-footer{margin-top:20px;padding-top:12px;border-top:1px solid var(--line)}label{display:block;margin:12px 0;font-size:12px}input[type=checkbox]{margin-right:8px;min-height:0}.dialog-error{font-size:12px;color:#222222}\n";
