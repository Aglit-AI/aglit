/** Shared visual contract for account authentication prompts and completion pages. */
export const AUTHENTICATION_SECURITY_ICON_SVG = '<svg viewBox="0 0 48 48" width="48" height="48" fill="none" aria-hidden="true"><rect x="11" y="21" width="26" height="21" rx="5" fill="#fafafa" stroke="currentColor" stroke-width="1.6"/><path d="M16 21v-8a8 8 0 0 1 16 0v8M24 29v6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

export const AUTHENTICATION_DIALOG_CSS = `
.aglit-auth-surface{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
.aglit-auth-page{margin:0;min-height:100vh;min-height:100svh;display:grid;place-items:center;background:#fff;color:#171717;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color-scheme:light}
.aglit-auth-dialog{box-sizing:border-box;width:calc(100% - 48px);max-width:400px;padding:32px 20px;text-align:center;background:#fff;color:#171717;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
dialog.aglit-auth-dialog{border:1px solid #e5e5e5;border-radius:16px;margin:auto;padding:32px}
dialog.aglit-auth-dialog::backdrop{background:rgb(0 0 0 / .25)}
.aglit-auth-dialog .auth-icon{display:flex;align-items:center;justify-content:center;width:48px;height:48px;margin:0 auto 24px}
.aglit-auth-dialog .auth-icon svg{width:48px;height:48px}
.aglit-auth-dialog h1,.aglit-auth-dialog h2{margin:0 0 12px;font-size:24px;line-height:1.3;font-weight:600;letter-spacing:-.035em}
.aglit-auth-dialog p{margin:0;font-size:14px;line-height:1.6;color:#667085;overflow-wrap:anywhere}
.aglit-auth-dialog .auth-footnote{margin-top:12px}
.aglit-auth-dialog .auth-actions{display:flex;justify-content:center;align-items:center;gap:12px;margin-top:24px}
.aglit-auth-dialog button,.aglit-auth-dialog .auth-primary{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:10px 20px;border:1px solid #171717;border-radius:8px;background:#171717;color:#fff;text-decoration:none;font-family:inherit;font-size:14px;font-weight:600;line-height:1.4;cursor:pointer}
.aglit-auth-dialog button{font-family:inherit;font-size:14px;font-weight:600}
.aglit-auth-dialog .auth-secondary{background:transparent;color:#667085;border-color:transparent}
.aglit-auth-dialog button:disabled{opacity:.5;cursor:wait}
.aglit-auth-dialog button:focus-visible,.aglit-auth-dialog a:focus-visible{outline:2px solid #171717;outline-offset:4px}
.aglit-auth-dialog button[hidden]{display:none}
@media(prefers-color-scheme:dark){
  .aglit-auth-page{color-scheme:dark;background:#000;color:#fafafa}
  .aglit-auth-surface,.aglit-auth-dialog,.aglit-auth-surface .bg-white{color-scheme:dark;background:#101010;color:#fafafa;border-color:#595959}
  .aglit-auth-dialog p,.aglit-auth-dialog .auth-secondary,.aglit-auth-surface .text-neutral-500{color:#c2c2c2}
  .aglit-auth-dialog .auth-primary,.aglit-auth-dialog button:not(.auth-secondary){background:#fafafa;color:#101010}
  .aglit-auth-dialog :is(button,a):focus-visible{outline-color:#fff}
}
`;
