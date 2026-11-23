import { managementAppearanceStyle, managementAppearanceScript } from './appearance';
import { managementFaviconLink, type ManagementFavicon } from './favicons';

/** Lightweight shared components for nonce-protected administration pages. */
export function managementComponents(root: ParentNode = document.body) {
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
    append(content, detail, dialogActions(cancel, submit)); append(root, dialog);
    dialog.addEventListener('close', () => { dialog.remove(); resolve(accepted); }, { once: true });
    dialog.showModal(); cancel.focus();
  });
  const statusBadge = (text: string, className = 'status') => element('span', text, className);
  return { element, append, actionButton, dialogFrame, dialogActions, confirmDialog, statusBadge };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);

/** Shared, metadata-free corporate sign-in for standalone management sites. */
export function managementSignInDocument(nonce: string, options: {
  title: string; returnPath: string; requestCodePath: string; verifyCodePath: string; googleSignInUrl?: string;
  favicon?: ManagementFavicon;
}) {
  return managementDocument(nonce, {
    title: 'Sign in to '+options.title, eyebrow: 'Aglit / Sign in', favicon: options.favicon,
    headingHtml: 'Sign in to '+escapeHtml(options.title),
    descriptionHtml: 'Use your Aglit account to continue.', refreshHtml: '',
    bodyHtml: (options.googleSignInUrl ? '<a class="google-sign-in" href="'+escapeHtml(options.googleSignInUrl)+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M21.6 12.23c0-.71-.06-1.39-.18-2.05H12v3.88h5.38a4.6 4.6 0 0 1-2 3.02v2.51h3.24c1.9-1.75 2.98-4.33 2.98-7.36Z"/><path fill="#34A853" d="M12 22c2.7 0 4.96-.9 6.62-2.41l-3.24-2.51c-.9.6-2.05.96-3.38.96-2.6 0-4.8-1.76-5.59-4.12H3.07v2.59A10 10 0 0 0 12 22Z"/><path fill="#FBBC05" d="M6.41 13.92a6 6 0 0 1 0-3.84V7.49H3.07a10 10 0 0 0 0 9.02l3.34-2.59Z"/><path fill="#EA4335" d="M12 5.96c1.47 0 2.79.5 3.82 1.49l2.87-2.87A9.6 9.6 0 0 0 12 2a10 10 0 0 0-8.93 5.49l3.34 2.59C7.2 7.72 9.4 5.96 12 5.96Z"/></svg>Continue with Google</a><div class="sign-in-divider">or continue with email</div>' : '') + '<form id="sign-in-email"><label>Email<input id="email" type="email" autocomplete="email" required maxlength="254"></label><button type="submit">Send sign-in code</button></form><form id="sign-in-code" hidden><label>Sign-in code<input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label><button type="submit" class="primary">Sign in</button><button id="change-email" type="button">Use another email</button></form>',
    style: 'main{max-width:480px;margin:8vh auto}input{display:block;width:100%;margin-top:8px}header .refresh-tools{display:none}.google-sign-in{display:flex;align-items:center;justify-content:center;gap:12px;background:var(--aglit-color-surface);border:1px solid var(--aglit-color-border);border-radius:8px;min-height:44px;font-size:14px;font-weight:600}.google-sign-in:hover{background:var(--aglit-color-raised);text-decoration:none}.google-sign-in svg{width:20px;height:20px}.sign-in-divider{display:flex;align-items:center;gap:14px;margin:24px 0 18px;color:var(--muted);font-size:12px}.sign-in-divider:before,.sign-in-divider:after{content:"";height:1px;flex:1;background:var(--line)}',
    script: `const __name=(target,value)=>Object.defineProperty(target,'name',{value,configurable:true});(${managementSignInBrowser.toString()})(${JSON.stringify(options)});`,
  });
}

function managementSignInBrowser(options: { returnPath: string; requestCodePath: string; verifyCodePath: string }) {
  const emailForm=document.querySelector<HTMLFormElement>('#sign-in-email')!;
  const codeForm=document.querySelector<HTMLFormElement>('#sign-in-code')!;
  const email=document.querySelector<HTMLInputElement>('#email')!;
  const code=document.querySelector<HTMLInputElement>('#code')!;
  const message=document.querySelector<HTMLElement>('#message')!;
  let pending=false;
  async function submit(path: string, body: { email: string; code?: string }) {
    if(pending)return false;
    pending=true;const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),20000);
    const buttons=Array.from(document.querySelectorAll<HTMLButtonElement>('button'));buttons.forEach(button=>button.disabled=true);
    try {
      message.textContent='';
      const response=await fetch(path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});
      if(!response.ok)throw Error(response.status===429?'Please wait before trying again.':'Sign-in was not accepted. Check your email and code.');
      // The canonical auth handler sets the HTTP-only session cookie. Never
      // copy session/refresh material into this component or browser storage.
      await response.body?.cancel();return true;
    } catch(error) {message.textContent=controller.signal.aborted?'Sign-in timed out. Please try again.':error instanceof Error?error.message:'Sign-in is unavailable.';return false;}
    finally {clearTimeout(timeout);pending=false;buttons.forEach(button=>button.disabled=false);}
  }
  emailForm.onsubmit=async event=>{event.preventDefault();if(await submit(options.requestCodePath,{email:email.value.trim()})){emailForm.hidden=true;codeForm.hidden=false;message.textContent='Enter the code sent to your email.';code.focus();}};
  codeForm.onsubmit=async event=>{event.preventDefault();if(await submit(options.verifyCodePath,{email:email.value.trim(),code:code.value})){code.value='';location.replace(options.returnPath);}};
  document.querySelector<HTMLButtonElement>('#change-email')!.onclick=()=>{code.value='';codeForm.hidden=true;emailForm.hidden=false;message.textContent='';email.focus();};
}

/** HTML fragments and scripts are authored application code, never request or API data. */
export function managementDocument(nonce: string, options: {
  title: string;
  favicon?: ManagementFavicon;
  eyebrow?: string;
  breadcrumbs?: boolean;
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
  const style = (managementAppearanceStyle + managementStyle + (options.breadcrumbs ? managementBreadcrumbStyle : '') + (options.style ?? '')).replace(/<\/style/gi, '<\\/style');
  const heading = `<h1>${options.headingHtml}</h1>`;
  const navigation = options.breadcrumbs ? `<nav class="management-breadcrumbs" aria-label="Breadcrumb">${heading}</nav>` : heading;
  const eyebrow = options.eyebrow ? `<div class="eyebrow">${escapeHtml(options.eyebrow)}</div>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script nonce="${attribute}">${managementAppearanceScript}</script><title>${escapeHtml(options.title)}</title>${managementFaviconLink(options.favicon)}<style nonce="${attribute}">${style}</style></head><body class="${escapeHtml(options.bodyClass ?? '')}"><main><header><div>${eyebrow}${navigation}<p class="muted">${options.descriptionHtml}</p></div><div class="refresh-tools"><span id="sync-state" class="sync-state" role="status">${escapeHtml(options.initialStatus ?? '')}</span>${options.refreshHtml}</div></header>${options.beforeMessageHtml ?? ''}<p id="message" role="status"></p>${options.bodyHtml}</main><script nonce="${attribute}">${script}</script></body></html>`;
}

const managementBreadcrumbStyle = `
.management-breadcrumbs h1{display:flex;align-items:baseline;flex-wrap:wrap;gap:8px 10px;overflow-wrap:anywhere}.management-breadcrumbs h1>a{color:var(--muted);font-weight:500;white-space:nowrap}.breadcrumb-separator{color:var(--muted);font-weight:400}
`;

// Populated from the existing administration theme; app-specific layout stays with each app.
export const managementStyle = "\n:root{--ink:var(--aglit-color-text);--muted:var(--aglit-color-secondary);--line:var(--aglit-color-border);--accent:var(--aglit-color-primary);--soft:var(--aglit-color-canvas);--surface:var(--aglit-color-surface);--bg:var(--aglit-color-canvas)}\n*{box-sizing:border-box}body{margin:0;background:var(--soft);color:var(--ink);font:13px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}main{max-width:1520px;margin:auto;padding:32px}header{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:24px}h1{font-size:28px;letter-spacing:-.8px;margin:7px 0}h2{font-size:18px;margin:0}h3{font-size:13px;margin:0}p{line-height:1.55}small,.muted{font-size:12px;color:var(--muted)}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}button,select,input{max-width:100%;font:inherit;border:1px solid var(--aglit-color-border);background:var(--aglit-color-surface);color:var(--ink);border-radius:8px;padding:8px 11px;min-height:36px}button{cursor:pointer;margin:4px 5px 4px 0;font-weight:550}button:hover{background:var(--aglit-color-raised);border-color:var(--aglit-color-border)}button:disabled{color:var(--aglit-color-secondary);background:var(--aglit-color-raised);border-color:var(--line);cursor:default;opacity:.8}button.primary{background:var(--accent);color:var(--aglit-color-on-primary);border-color:var(--accent)}button.primary:hover{opacity:.9}button.primary:disabled{background:var(--aglit-color-border);color:var(--aglit-color-secondary);border-color:var(--line)}:focus-visible{outline:3px solid var(--aglit-color-secondary);outline-offset:3px}summary{cursor:pointer}summary:hover{color:var(--accent)}[hidden]{display:none!important}.eyebrow{font-size:10px;letter-spacing:1.5px;font-weight:700;text-transform:uppercase;color:var(--accent)}header p{margin:0}.refresh-tools{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:flex-end}.sync-state{font-size:11px;color:var(--muted)}.sync-state[data-state=error]{color:var(--aglit-color-text);font-weight:600}.mono{font:11px ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}.back{display:inline-block;margin:4px 0 20px;font-size:12px}dialog{width:calc(100% - 32px);max-width:660px;max-height:90vh;border:1px solid var(--line);border-radius:16px;padding:0;box-shadow:0 20px 90px #00000040;color:var(--ink);background:var(--aglit-color-surface)}dialog::backdrop{background:#0000005c}.dialog-content{padding:26px}.dialog-content h3{margin:20px 0 10px}.dialog-content textarea{width:100%;border:1px solid var(--aglit-color-border);border-radius:8px;padding:12px;resize:vertical;background:var(--aglit-color-surface);color:var(--ink);font:12px ui-monospace,monospace}.dialog-footer{margin-top:20px;padding-top:12px;border-top:1px solid var(--line)}label{display:block;margin:12px 0;font-size:12px}input[type=checkbox]{margin-right:8px;min-height:0}.dialog-error{font-size:12px;color:var(--aglit-color-text)}\n";
