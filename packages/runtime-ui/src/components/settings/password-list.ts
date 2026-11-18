export interface PasswordRow {
  id: string;
  website: string;
  username: string;
  shared: boolean;
  canEdit: boolean;
  source?: string;
}

interface PasswordListOptions<Row extends PasswordRow> {
  sharedOnly?: boolean;
  signal: AbortSignal;
  load: (signal: AbortSignal) => Promise<{ rows: Row[]; incomplete?: boolean; unavailableSources?: string[] }>;
  reveal: (row: Row, signal: AbortSignal) => Promise<string>;
  update: (row: Row, password: string, signal: AbortSignal) => Promise<void>;
  onCount?: (count: number | null, incomplete: boolean) => void;
}

const mask = '******';

export function mountPasswordList<Row extends PasswordRow>(
  host: HTMLElement,
  options: PasswordListOptions<Row>,
) {
  const doc = host.ownerDocument;
  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, content?: string) => {
    const node = doc.createElement(tag);
    if (content) node.textContent = content;
    return node;
  };
  const button = (label: string, run: () => void, accessibleLabel?: string) => {
    const node = element('button', label);
    node.type = 'button';
    if (accessibleLabel) node.setAttribute('aria-label', accessibleLabel);
    node.onclick = run;
    return node;
  };
  const group = () => {
    const icon = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('width', '15');
    icon.setAttribute('height', '15');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '1.7');
    icon.setAttribute('stroke-linecap', 'round');
    icon.setAttribute('role', 'img');
    icon.setAttribute('aria-label', 'Team password');
    const title = doc.createElementNS(icon.namespaceURI, 'title');
    title.textContent = 'Team password';
    const path = doc.createElementNS(icon.namespaceURI, 'path');
    path.setAttribute('d', 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0');
    icon.append(title, path);
    return icon;
  };

  const style = element('style');
  style.textContent = `
    .aglit-password-list { min-width: 0; font: inherit; }
    .aglit-password-list h3 { margin: 0 0 8px; font-size: 1em; font-weight: 600; }
    .aglit-password-list ul { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line,#e5e5e5); border-radius: 8px; }
    .aglit-password-list li { padding: 10px 12px; }
    .aglit-password-list li + li { border-top: 1px solid var(--line,#e5e5e5); }
    .aglit-password-list .password-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; }
    .aglit-password-list .password-label { min-width: 0; overflow-wrap: anywhere; }
    .aglit-password-list .password-name, .aglit-password-list .password-actions { display: flex; align-items: center; gap: 7px; }
    .aglit-password-list small, .aglit-password-list p { color: var(--muted,#737373); overflow-wrap: anywhere; }
    .aglit-password-list p { margin: 6px 0; }
    .aglit-password-list [role=alert] { color: #991b1b; }
    .aglit-password-list form { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px; }
    .aglit-password-list button, .aglit-password-list input { min-height: 30px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--line,#e5e5e5); border-radius: 5px; padding: 3px 8px; }
    .aglit-password-list button:focus-visible, .aglit-password-list input:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    .aglit-password-list button { cursor: pointer; }
    .aglit-password-list button:disabled { opacity: .55; cursor: wait; }
    .aglit-password-list button.password-value { font-family: ui-monospace, monospace; max-width: 100%; overflow-wrap: anywhere; user-select: text; }
    .aglit-password-list .password-value[aria-pressed=true] { white-space: pre-wrap; }
  `;
  const section = element('section');
  section.className = 'aglit-password-list';
  const status = element('p', 'Loading passwords…');
  status.setAttribute('role', 'status');
  section.append(element('h3', options.sharedOnly ? 'Shared passwords' : 'Passwords'), status);
  host.replaceChildren(style, section);
  let clearActive = () => {};
  const clear = () => {
    clearActive();
    clearActive = () => {};
  };
  const onVisibility = () => { if (doc.hidden) clear(); };
  doc.addEventListener('visibilitychange', onVisibility, { signal: options.signal });
  options.signal.addEventListener('abort', clear, { once: true });
  const current = () => !options.signal.aborted && host.isConnected;

  const draw = (row: Row) => {
    const item = element('li');
    const line = element('div');
    line.className = 'password-row';
    const label = element('div');
    label.className = 'password-label';
    const name = element('div');
    name.className = 'password-name';
    name.append(element('strong', row.website));
    if (row.shared) name.append(group());
    label.append(name);
    const detail = [row.username, row.source].filter(Boolean).join(' · ');
    if (detail) label.append(element('small', detail));
    const actions = element('div');
    actions.className = 'password-actions';
    const feedback = element('div');
    feedback.setAttribute('role', 'status');
    let request: AbortController | undefined;
    let editor: HTMLFormElement | undefined;
    const description = row.username ? `${row.website} for ${row.username}` : row.website;
    const reset = () => {
      request?.abort();
      request = undefined;
      if (editor) {
        const input = editor.querySelector('input');
        if (input) input.value = '';
        editor.remove();
        editor = undefined;
      }
      feedback.replaceChildren();
      value.textContent = mask;
      value.setAttribute('aria-label', `Show password for ${description}`);
      value.setAttribute('aria-pressed', 'false');
      value.disabled = false;
    };
    const fail = (message: string) => feedback.replaceChildren(element('p', message));
    const value = button(mask, async () => {
      if (value.getAttribute('aria-pressed') === 'true') return clear();
      clear();
      clearActive = reset;
      value.disabled = true;
      const pending = request = new AbortController();
      try {
        const password = await options.reveal(row, AbortSignal.any([options.signal, pending.signal]));
        if (!current() || pending.signal.aborted) return;
        value.textContent = password;
        value.setAttribute('aria-label', `Hide password for ${description}`);
        value.setAttribute('aria-pressed', 'true');
      } catch {
        if (current() && !pending.signal.aborted) fail('Could not reveal this password.');
      } finally {
        if (request === pending) value.disabled = false;
      }
    }, `Show password for ${description}`);
    value.setAttribute('aria-pressed', 'false');
    value.className = 'password-value';
    actions.append(value);
    if (row.canEdit) {
      const edit = button('Edit', () => {
        clear();
        clearActive = reset;
        const form = editor = element('form');
        const input = element('input');
        input.type = 'password';
        input.autocomplete = 'new-password';
        input.required = true;
        input.maxLength = 8192;
        input.setAttribute('aria-label', `New password for ${description}`);
        const save = element('button', 'Save');
        save.type = 'submit';
        const cancel = button('Cancel', () => { clear(); edit.focus(); });
        form.append(input, save, cancel);
        form.onsubmit = async event => {
          event.preventDefault();
          if (request || !input.value.trim()) return;
          const pending = request = new AbortController();
          save.disabled = input.disabled = cancel.disabled = true;
          feedback.replaceChildren();
          try {
            await options.update(row, input.value, AbortSignal.any([options.signal, pending.signal]));
            if (!current() || pending.signal.aborted) return;
            clear();
            edit.focus();
            feedback.append(element('p', 'Password updated.'));
          } catch {
            if (current() && !pending.signal.aborted) fail('Could not confirm the password update.');
          } finally {
            if (request === pending) request = undefined;
            save.disabled = input.disabled = cancel.disabled = false;
          }
        };
        item.insertBefore(form, feedback);
        input.focus();
      }, `Edit password for ${description}`);
      actions.append(edit);
    }
    line.append(label, actions);
    item.append(line, feedback);
    return item;
  };

  const load = async () => {
    try {
      const { rows, incomplete = false, unavailableSources = [] } = await options.load(options.signal);
      if (!current()) return;
      options.onCount?.(rows.filter(row => row.shared).length, incomplete);
      if (unavailableSources.length) {
        const names = new Intl.ListFormat().format(unavailableSources);
        status.textContent = `Shared passwords from ${names} are unavailable.`;
      } else {
        status.textContent = incomplete ? 'Some team passwords are unavailable.' :
          rows.length ? '' : options.sharedOnly ? 'No shared passwords.' : 'No saved passwords.';
      }
      if (rows.length) {
        const list = element('ul');
        list.append(...rows.map(draw));
        section.append(list);
      }
    } catch {
      if (!current()) return;
      options.onCount?.(null, true);
      status.textContent = 'Passwords are unavailable.';
    }
  };
  void load();
  return { clear };
}
