/* Independent Aglit local login engine. This function runs only in Chrome's
 * isolated world in frame 0. Do not add page-controlled selectors or code. */
function fillManagedLogin(payload) {
  let filledUsername = false;
  let filledPassword = false;
  const fail = () => ({ ok: false, filledUsername, filledPassword, submitted: false });
  try {
    const expected = new URL(payload.origin);
    const safePage = () => globalThis.top === globalThis.self && location.protocol === 'https:' &&
      location.origin === expected.origin && !expected.username && !expected.password;
    if (!safePage()) return fail();
    const visible = element => {
      if (!(element instanceof HTMLElement) || !element.isConnected || element.hidden ||
          element.disabled || element.readOnly || element.closest('[inert]')) return false;
      for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (style.display === 'none' || style.visibility !== 'visible' || (style.opacity !== '' && Number(style.opacity) === 0) ||
            ancestor.hidden || ancestor.getAttribute('aria-hidden') === 'true') return false;
      }
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const isUsername = input => {
      const autocomplete = input.autocomplete.toLowerCase().split(/\s+/);
      return ['text', 'email'].includes(input.type) && !autocomplete.some(token => ['new-password', 'one-time-code'].includes(token)) &&
        (autocomplete.includes('username') || autocomplete.includes('email') || input.type === 'email' ||
          /^(user(name)?|email|login|identifier)$/i.test(input.name) ||
          /^(user(name)?|email|login|identifier)$/i.test(input.id));
    };
    const isPassword = input => input.type === 'password' &&
      !input.autocomplete.toLowerCase().split(/\s+/).some(token => ['new-password', 'one-time-code'].includes(token)) &&
      !/confirm|repeat|new.?password/i.test(input.name + ' ' + input.id);
    const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
    const candidates = Array.from(new Set(inputs.filter(input => isUsername(input) || isPassword(input))
      .map(input => input.form).filter(Boolean))).filter(form => {
        const fields = inputs.filter(input => input.form === form);
        return fields.some(isUsername) || fields.some(isPassword);
      });
    if (candidates.length === 0) {
      // Google's observed password reauthentication uses a JS button, not a form.
      // Support only this exact origin/route and an explicitly selected account;
      // never infer a destination or submit a form-less widget on another site.
      const googleOrigin = new URL('https://' + 'accounts.google.com').origin;
      const googlePage = () => safePage() && expected.origin === googleOrigin &&
        location.pathname === '/v3/signin/challenge/pwd';
      if (!googlePage()) return fail();
      const selectedAccount = () => {
        const accountLinks = Array.from(document.querySelectorAll('a, [role="link"]'))
          .filter(visible).filter(link => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(link.textContent.trim()));
        return accountLinks.length === 1 &&
          accountLinks[0].textContent.trim().toLowerCase() === payload.username.toLowerCase()
          ? accountLinks[0] : null;
      };
      const passwordFields = inputs.filter(input => input.type === 'password');
      const nextButtons = () => Array.from(document.querySelectorAll('button'))
        .filter(button => visible(button) && button.textContent.trim() === 'Next');
      const accountLink = selectedAccount();
      const password = passwordFields[0];
      const next = nextButtons()[0];
      const safeGoogleStep = () => googlePage() && accountLink && selectedAccount() === accountLink &&
        Array.from(document.querySelectorAll('input')).filter(visible)
          .filter(input => input.type === 'password' || isUsername(input)).length === 1 &&
        passwordFields.length === 1 && password && visible(password) && isPassword(password) &&
        password.name === 'Passwd' && !password.form && !password.hasAttribute('form') &&
        !document.querySelector('input[autocomplete="new-password"]') &&
        !Array.from(document.querySelectorAll('form')).some(visible) &&
        next && nextButtons().length === 1 && nextButtons()[0] === next &&
        next.type === 'button' && !next.form &&
        !['form', 'formaction', 'formtarget'].some(attribute => next.hasAttribute(attribute));
      if (!safeGoogleStep()) return fail();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (!setter) return fail();
      setter.call(password, payload.password);
      filledPassword = true;
      password.dispatchEvent(new Event('input', { bubbles: true }));
      if (!safeGoogleStep()) return fail();
      password.dispatchEvent(new Event('change', { bubbles: true }));
      if (!safeGoogleStep() || !password.checkValidity()) return fail();
      if (payload.submit) HTMLButtonElement.prototype.click.call(next);
      return { ok: true, filledUsername, filledPassword, submitted: payload.submit === true };
    }
    if (candidates.length !== 1 || inputs.some(input =>
      (isUsername(input) || isPassword(input)) && input.form !== candidates[0])) return fail();
    const form = candidates[0];
    const fields = inputs.filter(input => input.form === form);
    const usernames = fields.filter(isUsername);
    const passwords = fields.filter(isPassword);
    if (usernames.length > 1 || passwords.length > 1 || (!usernames.length && !passwords.length) ||
        form.querySelector('input[autocomplete="new-password"]')) return fail();
    // A password step with an already selected different account must not switch it.
    if (usernames[0]?.value && usernames[0].value.toLowerCase() !== payload.username.toLowerCase()) return fail();
    const savedIdentifiers = Array.from(form.querySelectorAll('input')).filter(input =>
      input.type === 'hidden' && /^(user(name)?|email|login|identifier)$/i.test(input.name));
    if (savedIdentifiers.some(input => input.value && input.value.toLowerCase() !== payload.username.toLowerCase())) return fail();
    const submitters = Array.from(form.querySelectorAll('button, input[type="submit"]'))
      .filter(button => button.form === form && button.type === 'submit' && visible(button));
    const safeForm = () => safePage() && form.isConnected &&
      (!passwords.length || form.method.toLowerCase() === 'post') &&
      new URL(form.action || location.href, location.href).origin === expected.origin &&
      new URL(form.action || location.href, location.href).protocol === 'https:' &&
      (!form.target || form.target === '_self') &&
      fields.every(input => input.form === form && visible(input)) &&
      submitters.every(button => {
        const destination = new URL(button.getAttribute('formaction') || form.action || location.href, location.href);
        const target = button.getAttribute('formtarget') || form.target;
        return destination.origin === expected.origin && destination.protocol === 'https:' &&
          (!target || target === '_self');
      });
    if (!safeForm() || (payload.submit && submitters.length !== 1)) return fail();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) return fail();
    const fill = (input, value) => {
      if (!safeForm()) return false;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      if (!safeForm()) return false;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return safeForm();
    };
    if (usernames[0]) {
      if (!fill(usernames[0], payload.username)) return fail();
      filledUsername = true;
    }
    if (passwords[0]) {
      if (!fill(passwords[0], payload.password)) return fail();
      filledPassword = true;
    }
    if (!safeForm()) return fail();
    if (payload.submit) {
      if (!form.checkValidity()) return fail();
      HTMLFormElement.prototype.requestSubmit.call(form, submitters[0]);
    }
    return { ok: true, filledUsername, filledPassword, submitted: payload.submit === true };
  } catch { return fail(); }
}
globalThis.AGLIT_FILL_MANAGED_LOGIN = fillManagedLogin;
if (typeof module !== 'undefined') module.exports = { fillManagedLogin };
