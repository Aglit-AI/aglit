/* Native-bridge-only handoff. Neither function is callable through page messages.
 * The secret exists only in the extension worker and isolated-world arguments.
 * Keep this provider-specific: arbitrary selectors and destinations are unsafe. */
function readGoogleAppPassword({ username }) {
  try {
    if (
      top !== self ||
      location.origin !== 'https://myaccount.google.com' ||
      !/^\/u\/\d+\/apppasswords$/.test(location.pathname)
    )
      return null;
    const accounts = Array.from(document.querySelectorAll('[aria-label]'))
      .map(element => element.getAttribute('aria-label'))
      .filter(label => /^Google Account:/.test(label));
    if (accounts.length !== 1 || !accounts[0].includes('(' + username + ')')) return null;
    const dialogs = document.querySelectorAll('[role="dialog"]');
    if (dialogs.length !== 1) return null;
    const headings = dialogs[0].querySelectorAll('h2.XfTrZ');
    if (
      headings.length !== 1 ||
      headings[0].querySelectorAll('span').length !== 16 ||
      headings[0].getBoundingClientRect().width <= 0 ||
      getComputedStyle(headings[0]).visibility !== 'visible'
    )
      return null;
    for (let element = headings[0]; element; element = element.parentElement) {
      const style = getComputedStyle(element);
      if (
        element.hidden ||
        element.closest('[inert]') ||
        element.getAttribute('aria-hidden') === 'true' ||
        style.display === 'none' ||
        style.visibility !== 'visible' ||
        (style.opacity !== '' && Number(style.opacity) === 0)
      )
        return null;
    }
    const value = headings[0].textContent.replace(/\s/g, '');
    return /^[a-z]{16}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

function fillGoogleSendAs({ username, senderEmail, accountIndex, value, validateOnly }) {
  try {
    const safePage = () =>
      top === self &&
      location.origin === 'https://mail.google.com' &&
      location.pathname === '/mail/u/' + accountIndex + '/';
    if (!safePage()) return { ok: false };
    const visible = element => {
      if (
        !(element instanceof HTMLInputElement) ||
        !element.isConnected ||
        element.disabled ||
        element.readOnly ||
        element.closest('[inert]')
      )
        return false;
      for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (
          ancestor.hidden ||
          ancestor.getAttribute('aria-hidden') === 'true' ||
          style.display === 'none' ||
          style.visibility !== 'visible' ||
          (style.opacity !== '' && Number(style.opacity) === 0)
        )
          return false;
      }
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const fields = document.querySelectorAll('input[name="cfsw"][type="password"]');
    if (fields.length !== 1 || !visible(fields[0]) || fields[0].value) return { ok: false };
    const field = fields[0];
    const form = field.form;
    const one = name => {
      const elements = form?.querySelectorAll('[name="' + name + '"]');
      return elements?.length === 1 ? elements[0] : null;
    };
    const safeForm = () =>
      safePage() &&
      form?.isConnected &&
      field.form === form &&
      visible(field) &&
      form.method.toLowerCase() === 'post' &&
      (!form.target || form.target === '_self') &&
      new URL(form.action, location.href).origin === location.origin &&
      one('cfsl')?.value === username &&
      one('cfa')?.value === senderEmail &&
      one('cfss')?.value === 'smtp.gmail.com' &&
      one('cfsp')?.value === '587' &&
      form.querySelectorAll('input[name="sm587"]:checked').length === 1 &&
      form.querySelector('input[name="sm587"]:checked')?.value === '2' &&
      Array.from(form.querySelectorAll('[formaction], [formtarget]')).every(
        element =>
          (!element.getAttribute('formtarget') || element.getAttribute('formtarget') === '_self') &&
          new URL(element.getAttribute('formaction') || form.action, location.href).origin ===
            location.origin
      );
    if (!safeForm()) return { ok: false };
    if (validateOnly === true) return { ok: true };
    if (typeof value !== 'string' || !/^[a-z]{16}$/.test(value)) return { ok: false };
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) return { ok: false };
    setter.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    if (!safeForm()) {
      setter.call(field, '');
      return { ok: false };
    }
    field.dispatchEvent(new Event('change', { bubbles: true }));
    if (!safeForm() || field.value !== value) {
      setter.call(field, '');
      return { ok: false };
    }
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
globalThis.AGLIT_READ_GOOGLE_APP_PASSWORD = readGoogleAppPassword;
globalThis.AGLIT_FILL_GOOGLE_SEND_AS = fillGoogleSendAs;
if (typeof module !== 'undefined') module.exports = { readGoogleAppPassword, fillGoogleSendAs };
