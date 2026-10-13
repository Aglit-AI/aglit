'use strict';
const field = id => document.getElementById(id);
let selected = null;
let scripts = [];
let busy = false;
const status = text => { field('status').textContent = text; };
function edit(script) {
  selected = script?.id || null;
  field('name').value = script?.name || '';
  field('matches').value = script?.matches.join('\n') || '';
  field('excludeMatches').value = script?.excludeMatches?.join('\n') || '';
  field('code').value = script?.code || '';
  field('runAt').value = script?.runAt || 'document_idle';
  field('enabled').checked = script?.enabled ?? true;
  field('delete').disabled = !selected;
}
function render() {
  field('list').replaceChildren();
  for (const script of scripts) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${script.enabled ? '●' : '○'} ${script.name}`;
    button.addEventListener('click', () => { if (!busy) edit(script); });
    field('list').append(button);
  }
}
async function command(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.success) throw new Error(result?.error || 'The script manager is unavailable. Reload the extension.');
  scripts = result.scripts;
  render();
  return result;
}
field('new').addEventListener('click', () => { if (!busy) edit(null); });
field('editor').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const script = { id: selected || `aglit-user-${crypto.randomUUID()}`, name: field('name').value,
    code: field('code').value, matches: field('matches').value.split('\n').map(s => s.trim()).filter(Boolean),
    excludeMatches: field('excludeMatches').value.split('\n').map(s => s.trim()).filter(Boolean),
    runAt: field('runAt').value, enabled: field('enabled').checked };
  busy = true;
  field('save').disabled = true;
  try {
    if (!script.name.trim() || script.name.length > 120 || !script.code.trim() ||
        new TextEncoder().encode(script.code).length > 65536 ||
        !script.matches.length || script.matches.length > 20 ||
        script.excludeMatches.length > 20 ||
        ![...script.matches, ...script.excludeMatches].every(p => p.length <= 2048 && /^(https?|\*):\/\/(\*|(?:\*\.)?[a-zA-Z0-9.-]+)\/[^\s]*$/.test(p))) {
      throw new Error('Supply a name, at most 64 KiB of JavaScript, and valid HTTP/HTTPS website match patterns.');
    }
    // Keep the permission request in the direct user gesture. The worker
    // independently validates every field and verifies the resulting grants.
    if (script.enabled && !await chrome.permissions.request({ origins: script.matches })) {
      throw new Error('Website access was declined. Your script was not changed.');
    }
    await command({ action: 'scripts:save', script });
    edit(script);
    status('Saved. Reload the matching website to apply this script.');
  } catch (error) { status(error.message); }
  finally { busy = false; field('save').disabled = false; }
});
field('delete').addEventListener('click', async () => {
  if (!selected || busy) return;
  busy = true;
  try { await command({ action: 'scripts:delete', id: selected }); edit(null); status('Deleted. Reload open websites to stop code already running.'); }
  catch (error) { status(error.message); }
  finally { busy = false; }
});
void command({ action: 'scripts:list' }).then(result => {
  edit(null); status([result.migrationNote, result.ready ? 'Select a script or create one.' : result.error].filter(Boolean).join('\n'));
}).catch(error => status(error.message));
