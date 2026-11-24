import { trackTopLoading } from '../ui/top-loading-bar';

export interface PasswordRow {
  id: string;
  website: string;
  username: string;
  description?: string;
  shared: boolean;
  canEdit: boolean;
  canDelete?: boolean;
  source?: string;
  fileSize?: number;
  canDownload?: boolean;
}

type Source = { deviceId: string; name: string };
type NewPassword = { website: string; username: string; password: string; description?: string } | File;

interface PasswordListOptions<Row extends PasswordRow> {
  sharedOnly?: boolean;
  signal: AbortSignal;
  load: (signal: AbortSignal) => Promise<{ rows: Row[]; incomplete?: boolean; unavailableSources?: string[]; unsupportedSources?: string[]; sources?: Source[] }>;
  saveNew?: (source: Source, value: NewPassword, signal: AbortSignal) => Promise<void>;
  remove?: (row: Row, signal: AbortSignal) => Promise<void>;
  pageSize?: number;
  download?: (row: Row, signal: AbortSignal) => Promise<Blob>;
  reveal: (row: Row, signal: AbortSignal) => Promise<string>;
  update: (row: Row, password: string | undefined, signal: AbortSignal, description?: string) => Promise<void>;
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
    .aglit-password-list .password-description { display: block; margin-top: 3px; white-space: pre-wrap; }
    .aglit-password-list p { margin: 6px 0; }
    .aglit-password-list [role=alert] { color: var(--aglit-color-danger); }
    .aglit-password-list form { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px; }
    .aglit-password-list button, .aglit-password-list input, .aglit-password-list select { min-height: 30px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--line,#e5e5e5); border-radius: 5px; padding: 3px 8px; }
    .aglit-password-list button:focus-visible, .aglit-password-list input:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    .aglit-password-list button { cursor: pointer; }
    .aglit-password-list button:disabled { opacity: .55; cursor: wait; }
    .aglit-password-list button.password-value { font-family: ui-monospace, monospace; max-width: 100%; overflow-wrap: anywhere; user-select: text; }
    .aglit-password-list .password-value[aria-pressed=true] { white-space: pre-wrap; }
    .aglit-password-list .password-heading, .aglit-password-list .password-actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
    .aglit-password-list .password-heading { justify-content:space-between; }
    .aglit-password-list .password-pagination { display:flex; justify-content:space-between; align-items:center; gap:8px; margin-top:10px; }
    .aglit-password-list .password-delete { color:var(--aglit-color-danger); }
    .aglit-password-list .password-heading h3 { margin:0; }
    .aglit-password-list .password-create { display:grid; gap:8px; padding:12px; border:1px solid var(--line,#e5e5e5); border-radius:8px; }
    .aglit-password-list .password-create label { display:grid; gap:3px; }
    .aglit-password-list .password-create input, .aglit-password-list .password-create select { width:100%; min-width:0; }
    .aglit-password-list .password-create .password-actions { justify-content:flex-end; }
    .aglit-password-list .password-create button[type=submit] { background:var(--aglit-color-primary); color:var(--aglit-color-on-primary); }
    .aglit-password-list [hidden] { display:none !important; }
  `;
  const section = element('section');
  section.className = 'aglit-password-list';
  const status = element('p');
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
  let visibleRows: Row[] = [];
  let page = 0;
  const pagination = element('nav');
  pagination.className = 'password-pagination';
  pagination.setAttribute('aria-label', 'Password pages');
  pagination.hidden = true;
  const pageLabel = element('span');
  pageLabel.setAttribute('role', 'status');
  const previous = button('Previous', () => { clear(); page -= 1; renderPage(); if (previous.disabled) next.focus(); });
  const next = button('Next', () => { clear(); page += 1; renderPage(); if (next.disabled) previous.focus(); });
  pagination.append(previous, pageLabel, next);
  section.append(heading, support, createHost, status, notice, list, pagination);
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
    const descriptionInput = element('input');
    descriptionInput.maxLength = 500;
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
      field('Description (optional)', descriptionInput);
      if (!options.sharedOnly) form.append(element('small', 'Saved to this employee’s team-shared passwords.'));
    }
    if (options.sharedOnly) field('Save on computer', computer);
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
      const value: NewPassword = uploaded ?? { website: website.value.trim(), username: username.value.trim(), password: password.value, description: descriptionInput.value.trim() || undefined };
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
  const addCredential = button(options.sharedOnly ? 'Add Credential' : 'New password', () => openCreate(false, addCredential));
  const addFile = button('Add File', () => openCreate(true, addFile));
  addCredential.disabled = addFile.disabled = true;
  if (options.saveNew) {
    const add = element('div');
    add.className = 'password-actions';
    add.append(addCredential);
    if (options.sharedOnly) add.append(addFile);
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
    if (row.description?.trim()) {
      const note = element('small', row.description);
      note.className = 'password-description';
      label.append(note);
    }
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
        input.maxLength = 8192;
        input.setAttribute('aria-label', `New password for ${description}`);
        input.placeholder = 'Leave blank to keep password';
        const descriptionInput = element('input');
        descriptionInput.maxLength = 500;
        descriptionInput.value = row.description ?? '';
        descriptionInput.placeholder = 'Description (optional)';
        descriptionInput.setAttribute('aria-label', 'Description');
        const save = element('button', 'Save');
        save.type = 'submit';
        const cancel = button('Cancel', () => { clear(); edit.focus(); });
        form.append(input, descriptionInput, save, cancel);
        form.onsubmit = async event => {
          event.preventDefault();
          const password = input.value.trim() ? input.value : undefined;
          const description = descriptionInput.value.trim();
          const changedDescription = description === (row.description ?? '') ? undefined : description;
          if (request || (password === undefined && changedDescription === undefined)) return;
          const pending = request = new AbortController();
          save.disabled = input.disabled = descriptionInput.disabled = cancel.disabled = true;
          feedback.replaceChildren();
          try {
            await options.update(row, password, AbortSignal.any([options.signal, pending.signal]), changedDescription);
            if (!current() || pending.signal.aborted) return;
            clear();
            edit.focus();
            if (changedDescription !== undefined) {
              notice.textContent = 'Credential updated.';
              await load();
            } else feedback.append(element('p', 'Password updated.'));
          } catch {
            if (current() && !pending.signal.aborted) fail('Could not confirm the password update.');
          } finally {
            if (request === pending) request = undefined;
            save.disabled = input.disabled = descriptionInput.disabled = cancel.disabled = false;
          }
        };
        item.insertBefore(form, feedback);
        input.focus();
      }, `Edit password for ${description}`);
      actions.append(edit);
    } else if (!options.sharedOnly) {
      const edit = button('Edit', () => { clear(); fail('Edit this password in its original password source.'); }, `Edit password for ${description}`);
      actions.append(edit);
    }
    const remove = options.remove;
    if (remove && row.canDelete) {
      const removeButton = button('Delete', () => {
        clear();
        clearActive = reset;
        const confirmation = element('p', 'Delete this shared copy? The original password is not changed.');
        const cancel = button('Cancel', () => { clear(); removeButton.focus(); });
        const confirm = button('Confirm deletion', async () => {
          if (request) return;
          const pending = request = new AbortController();
          confirm.disabled = cancel.disabled = true;
          try {
            await remove(row, AbortSignal.any([options.signal, pending.signal]));
            if (!current() || pending.signal.aborted) return;
            clear();
            visibleRows = visibleRows.filter(item => item !== row);
            renderPage();
            notice.textContent = 'Password deleted.';
            await load();
          } catch {
            if (current() && !pending.signal.aborted) fail('Could not confirm password deletion.');
          } finally {
            if (request === pending) request = undefined;
            confirm.disabled = cancel.disabled = false;
          }
        });
        confirm.className = 'password-delete';
        const controls = element('div');
        controls.className = 'password-actions';
        controls.append(cancel, confirm);
        feedback.replaceChildren(confirmation, controls);
        cancel.focus();
      }, `Delete password for ${description}`);
      removeButton.className = 'password-delete';
      actions.append(removeButton);
    }
    line.append(label, actions);
    item.append(line, feedback);
    return item;
  };

  function renderPage() {
    const size = options.pageSize ?? Math.max(1, visibleRows.length);
    const pageCount = Math.max(1, Math.ceil(visibleRows.length / size));
    page = Math.min(Math.max(0, page), pageCount - 1);
    list.replaceChildren(...visibleRows.slice(page * size, (page + 1) * size).map(draw));
    list.hidden = !visibleRows.length;
    pagination.hidden = pageCount === 1;
    pageLabel.textContent = `Page ${page + 1} of ${pageCount}`;
    previous.disabled = page === 0;
    next.disabled = page === pageCount - 1;
  }

  const load = async () => {
    try {
      const { rows, incomplete = false, unavailableSources = [], unsupportedSources = [], sources: available = [] } = await options.load(options.signal);
      if (!current()) return;
      sources = available;
      addCredential.disabled = addFile.disabled = !sources.length;
      if (options.saveNew) {
        support.textContent = unsupportedSources.length
          ? 'Update ' + unsupportedSources.join(', ') + ' to add credentials or files there.'
          : !sources.length ? (options.sharedOnly ? 'An available team computer is required to add credentials or files.' : 'Adding a password requires an enrolled team and administrator access.') : '';
      }
      options.onCount?.(rows.filter(row => row.shared && row.fileSize === undefined).length, incomplete);
      if (unavailableSources.length) {
        const names = unavailableSources.join(', ');
        status.textContent = `Shared passwords from ${names} are unavailable.`;
      } else {
        status.textContent = incomplete ? 'Some team passwords are unavailable.' :
          rows.length ? '' : options.sharedOnly ? 'No shared passwords.' : 'No saved passwords.';
      }
      clear();
      visibleRows = rows;
      renderPage();
    } catch {
      if (!current()) return;
      options.onCount?.(null, true);
      status.textContent = 'Passwords are unavailable.';
    }
  };
  void trackTopLoading(load(), options.signal);
  return { clear };
}
