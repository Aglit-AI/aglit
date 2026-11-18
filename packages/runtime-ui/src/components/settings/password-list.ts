export interface PasswordRow {
  id: string;
  website: string;
  username: string;
  shared: boolean;
  canEdit: boolean;
  source?: string;
  fileSize?: number;
  canDownload?: boolean;
}

type Source = { deviceId: string; name: string };
type NewPassword = { website: string; username: string; password: string } | File;

interface PasswordListOptions<Row extends PasswordRow> {
  sharedOnly?: boolean;
  signal: AbortSignal;
  load: (signal: AbortSignal) => Promise<{ rows: Row[]; incomplete?: boolean; unavailableSources?: string[]; unsupportedSources?: string[]; sources?: Source[] }>;
  saveNew?: (source: Source, value: NewPassword, signal: AbortSignal) => Promise<void>;
  download?: (row: Row, signal: AbortSignal) => Promise<Blob>;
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
    .aglit-password-list button, .aglit-password-list input, .aglit-password-list select { min-height: 30px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--line,#e5e5e5); border-radius: 5px; padding: 3px 8px; }
    .aglit-password-list button:focus-visible, .aglit-password-list input:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    .aglit-password-list button { cursor: pointer; }
    .aglit-password-list button:disabled { opacity: .55; cursor: wait; }
    .aglit-password-list button.password-value { font-family: ui-monospace, monospace; max-width: 100%; overflow-wrap: anywhere; user-select: text; }
    .aglit-password-list .password-value[aria-pressed=true] { white-space: pre-wrap; }
    .aglit-password-list .password-heading, .aglit-password-list .password-actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
    .aglit-password-list .password-heading { justify-content:space-between; }
    .aglit-password-list .password-heading h3 { margin:0; }
    .aglit-password-list .password-create { display:grid; gap:8px; padding:12px; border:1px solid var(--line,#e5e5e5); border-radius:8px; }
    .aglit-password-list .password-create label { display:grid; gap:3px; }
    .aglit-password-list .password-create input, .aglit-password-list .password-create select { width:100%; min-width:0; }
    .aglit-password-list .password-create .password-actions { justify-content:flex-end; }
    .aglit-password-list .password-create button[type=submit] { background:#171717; color:#fff; }
    .aglit-password-list [hidden] { display:none !important; }
  `;
  const section = element('section');
  section.className = 'aglit-password-list';
  const status = element('p', 'Loading passwords…');
  status.setAttribute('role', 'status');
  const heading = element('div');
  heading.className = 'password-heading';
  heading.append(element('h3', options.sharedOnly ? 'Shared passwords' : 'Passwords'));
  const createHost = element('div');
  const notice = element('p');
  notice.setAttribute('role', 'status');
  const support = element('p');
  const list = element('ul');
  list.hidden = true;
  section.append(heading, support, createHost, status, notice, list);
  host.replaceChildren(style, section);
  let sources: Source[] = [];
  let clearActive = () => {};
  const clear = () => {
    clearActive();
    clearActive = () => {};
  };
  const onVisibility = () => { if (doc.hidden) clear(); };
  doc.addEventListener('visibilitychange', onVisibility, { signal: options.signal });
  options.signal.addEventListener('abort', clear, { once: true });
  const current = () => !options.signal.aborted && host.isConnected;

  function openCreate(fileMode: boolean, opener: HTMLButtonElement) {
    if (!options.saveNew || !sources.length || !current()) return;
    clear();
    notice.textContent = '';
    const form = element('form');
    form.className = 'password-create';
    form.setAttribute('aria-label', fileMode ? 'Add file' : 'Add credential');
    const computer = element('select');
    for (const source of sources) {
      const option = element('option', source.name);
      option.value = source.deviceId;
      computer.append(option);
    }
    const field = (label: string, input: HTMLInputElement | HTMLSelectElement) => {
      const wrap = element('label', label);
      wrap.append(input);
      form.append(wrap);
    };
    const website = element('input');
    website.maxLength = 300;
    website.required = true;
    const username = element('input');
    username.maxLength = 300;
    const password = element('input');
    password.type = 'password';
    password.autocomplete = 'new-password';
    password.maxLength = 8192;
    password.required = true;
    const file = element('input');
    file.type = 'file';
    file.required = true;
    if (fileMode) {
      field('File', file);
      const limit = element('small', 'Up to 64 KiB.');
      limit.id = 'shared-password-file-limit';
      file.setAttribute('aria-describedby', limit.id);
      form.append(limit);
    } else {
      field('Website or app', website);
      field('Username', username);
      field('Password', password);
    }
    field('Save on computer', computer);
    const feedback = element('p');
    feedback.setAttribute('role', 'alert');
    const actions = element('div');
    actions.className = 'password-actions';
    const cancel = button('Cancel', () => { clear(); opener.focus(); });
    const save = element('button', 'Save');
    save.type = 'submit';
    actions.append(cancel, save);
    form.append(feedback, actions);
    createHost.replaceChildren(form);
    const pending = new AbortController();
    clearActive = () => {
      pending.abort();
      password.value = file.value = '';
      form.remove();
    };
    (fileMode ? file : website).focus();
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled || !options.saveNew || pending.signal.aborted) return;
      const source = sources.find(item => item.deviceId === computer.value);
      const uploaded = file.files?.[0];
      if (!source || fileMode && !uploaded) return;
      if (uploaded && (uploaded.size === 0 || uploaded.size > 64 * 1024)) {
        feedback.textContent = 'Choose a file between 1 byte and 64 KiB.';
        return;
      }
      const value: NewPassword = uploaded ?? { website: website.value.trim(), username: username.value.trim(), password: password.value };
      password.value = '';
      feedback.textContent = '';
      save.disabled = true;
      try {
        await options.saveNew(source, value, AbortSignal.any([options.signal, pending.signal]));
        if (!current() || pending.signal.aborted) return;
        clear();
        opener.focus();
        notice.textContent = fileMode ? 'File saved.' : 'Credential saved.';
        await load();
      } catch (error) {
        if (!current() || pending.signal.aborted) return;
        const message = error instanceof Error ? error.message : '';
        feedback.textContent = message === 'Team administrator required' ? message :
          message === 'Invalid password settings input' ? 'Check the details and try again.' :
          'Save could not be confirmed. Check the list before retrying.';
      } finally {
        save.disabled = false;
      }
    };
  }
  const addCredential = button('Add Credential', () => openCreate(false, addCredential));
  const addFile = button('Add File', () => openCreate(true, addFile));
  addCredential.disabled = addFile.disabled = true;
  if (options.saveNew) {
    const add = element('div');
    add.className = 'password-actions';
    add.append(addCredential, addFile);
    heading.append(add);
  }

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
    const detail = [row.fileSize === undefined ? row.username : row.fileSize + ' bytes', row.source].filter(Boolean).join(' · ');
    if (detail) label.append(element('small', detail));
    const actions = element('div');
    actions.className = 'password-actions';
    const feedback = element('div');
    feedback.setAttribute('role', 'status');
    let request: AbortController | undefined;
    let editor: HTMLFormElement | undefined;
    const description = row.username ? `${row.website} for ${row.username}` : row.website;

    if (row.fileSize !== undefined) {
      const downloadFile = options.download;
      if (row.canDownload && downloadFile) {
        const download = button('Download', async () => {
          clear();
          const pending = new AbortController();
          clearActive = () => { pending.abort(); };
          feedback.replaceChildren();
          download.disabled = true;
          try {
            const file = await downloadFile(row, AbortSignal.any([options.signal, pending.signal]));
            if (!current() || pending.signal.aborted) return;
            const url = URL.createObjectURL(file);
            const link = element('a');
            link.href = url;
            link.download = row.website;
            item.append(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          } catch {
            if (current() && !pending.signal.aborted) feedback.append(element('p', 'File could not be downloaded.'));
          } finally {
            download.disabled = false;
          }
        }, 'Download ' + row.website);
        actions.append(download);
      }
      line.append(label, actions);
      item.append(line, feedback);
      return item;
    }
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
      const { rows, incomplete = false, unavailableSources = [], unsupportedSources = [], sources: available = [] } = await options.load(options.signal);
      if (!current()) return;
      sources = available;
      addCredential.disabled = addFile.disabled = !sources.length;
      if (options.saveNew) {
        support.textContent = unsupportedSources.length
          ? 'Update ' + unsupportedSources.join(', ') + ' to add credentials or files there.'
          : !sources.length ? 'An available team computer is required to add credentials or files.' : '';
      }
      options.onCount?.(rows.filter(row => row.shared).length, incomplete);
      if (unavailableSources.length) {
        const names = unavailableSources.join(', ');
        status.textContent = `Shared passwords from ${names} are unavailable.`;
      } else {
        status.textContent = incomplete ? 'Some team passwords are unavailable.' :
          rows.length ? '' : options.sharedOnly ? 'No shared passwords.' : 'No saved passwords.';
      }
      list.replaceChildren(...rows.map(draw));
      list.hidden = !rows.length;
    } catch {
      if (!current()) return;
      options.onCount?.(null, true);
      status.textContent = 'Passwords are unavailable.';
    }
  };
  void load();
  return { clear };
}
