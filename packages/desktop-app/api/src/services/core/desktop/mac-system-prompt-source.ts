/** OS-supplied JXA/Accessibility only; no editable values or credentials are read. */
export const macSystemPromptSource = String.raw`
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id*']]);
ObjC.bindFunction('AXUIElementSetMessagingTimeout', ['int', ['id', 'float']]);
ObjC.bindFunction('AXUIElementPerformAction', ['int', ['id', 'id']]);
ObjC.bindFunction('_AXUIElementGetWindow', ['int', ['id', 'unsigned int*']]);
ObjC.bindFunction('CFEqual', ['bool', ['id', 'id']]);
ObjC.bindFunction('getuid', ['unsigned int', []]);
ObjC.bindFunction('alarm', ['unsigned int', ['unsigned int']]);
ObjC.bindFunction('proc_pidpath', ['int', ['int', 'void*', 'unsigned int']]);
$.alarm(55);

const input = $.NSFileHandle.fileHandleWithStandardInput;
const output = $.NSFileHandle.fileHandleWithStandardOutput;
const securityAgent = '/System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent';
let inputBuffer = '', pressed = false;
function emit(value) {
  output.writeData($(JSON.stringify(value) + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
}
function read() {
  while (inputBuffer.indexOf('\n') < 0) {
    const data = input.availableData;
    if (Number(data.length) === 0) throw Error('native_unavailable');
    inputBuffer += ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
    if (inputBuffer.length > 65536) throw Error('invalid_input');
  }
  const end = inputBuffer.indexOf('\n'), line = inputBuffer.slice(0, end);
  inputBuffer = inputBuffer.slice(end + 1);
  return JSON.parse(line);
}
function attribute(element, name) {
  const result = Ref();
  return $.AXUIElementCopyAttributeValue(element, $(name), result) === 0 ? result[0] : null;
}
function text(value) {
  if (value === null) return '';
  const plain = ObjC.unwrap(value);
  if (typeof plain !== 'string') return '';
  if (plain.length > 4096) throw Error('unsupported_prompt');
  return plain;
}
function array(value, maximum) {
  if (value === null) return [];
  const plain = ObjC.unwrap(value);
  if (!Array.isArray(plain) || plain.length > maximum) throw Error('unsupported_prompt');
  return plain;
}
function enabled(element) {
  const value = attribute(element, 'AXEnabled');
  return value !== null && ObjC.unwrap(value) === true;
}
function agentPids() {
  const task = $.NSTask.alloc.init, pipe = $.NSPipe.pipe;
  task.launchPath = '/bin/ps'; task.arguments = ['-axo', 'pid=,uid=,comm='];
  task.standardOutput = pipe; task.standardError = $.NSFileHandle.fileHandleWithNullDevice;
  task.launch;
  const data = pipe.fileHandleForReading.readDataToEndOfFile;
  task.waitUntilExit;
  if (Number(task.terminationStatus) !== 0) throw Error('native_unavailable');
  const rows = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)).split('\n');
  const pids = [];
  for (const row of rows) {
    const fields = row.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!fields || Number(fields[2]) !== Number($.getuid()) || fields[3] !== securityAgent) continue;
    const pid = Number(fields[1]), buffer = $.NSMutableData.dataWithLength(4096);
    const length = Number($.proc_pidpath(pid, buffer.mutableBytes, 4096));
    if (length <= 0) continue;
    const nativePath = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(
      buffer, $.NSUTF8StringEncoding)).split(String.fromCharCode(0))[0];
    if (nativePath === securityAgent) pids.push(pid);
  }
  return pids;
}
function snapshot(pid, window) {
  const number = Ref();
  if ($._AXUIElementGetWindow(window, number) !== 0 || !Number(number[0])) throw Error('unsupported_prompt');
  const queue = [[window, 0]], texts = [], labels = [], buttons = {};
  let editable = false, visited = 0;
  while (queue.length) {
    const entry = queue.shift(), element = entry[0], depth = entry[1];
    if (++visited > 160 || depth > 12) throw Error('unsupported_prompt');
    const role = text(attribute(element, 'AXRole')), subrole = text(attribute(element, 'AXSubrole'));
    if (['AXTextField', 'AXTextArea', 'AXComboBox'].indexOf(role) >= 0 || subrole === 'AXSecureTextField') editable = true;
    if (['AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXMenuButton'].indexOf(role) >= 0) throw Error('unsupported_prompt');
    // Never query AXValue on an input, including secure fields.
    if (role === 'AXStaticText') {
      const value = text(attribute(element, 'AXValue'));
      if (value) texts.push(value);
    }
    if (role === 'AXButton') {
      const label = text(attribute(element, 'AXTitle')) || text(attribute(element, 'AXDescription'));
      if (Object.prototype.hasOwnProperty.call(buttons, label)) throw Error('unsupported_prompt');
      labels.push(label); buttons[label] = { element: element, enabled: enabled(element) };
    }
    for (const child of array(attribute(element, 'AXChildren'), 40)) queue.push([child, depth + 1]);
  }
  const visible = texts.join('\n');
  if (visible.length > 4096) throw Error('unsupported_prompt');
  const supported = JSON.stringify(labels.filter(label => label !== 'Help').sort()) === JSON.stringify(['Allow', 'Always Allow', 'Deny']) &&
    buttons.Allow.enabled && buttons.Deny.enabled && visible.toLowerCase().indexOf('keychain') >= 0;
  const prompt = { pid: pid, window_id: Number(number[0]), text: visible, buttons: labels.sort(),
    requires_authentication: editable, allowed_responses: editable ? ['deny'] : ['allow_once', 'deny'] };
  // This private snapshot is correlation only; the service supplies the opaque challenge.
  return { window: window, prompt: prompt, fingerprint: JSON.stringify(prompt), supported: supported, buttons: buttons };
}
function scan() {
  const matches = [];
  for (const pid of agentPids()) {
    const app = $.AXUIElementCreateApplication(pid);
    $.AXUIElementSetMessagingTimeout(app, 0.3);
    for (const window of array(attribute(app, 'AXWindows'), 8)) matches.push(snapshot(pid, window));
  }
  return matches;
}
function select(matches) {
  const supported = matches.filter(entry => entry.supported);
  if (supported.length !== 1) return null;
  const selected = supported[0], app = $.AXUIElementCreateApplication(selected.prompt.pid);
  $.AXUIElementSetMessagingTimeout(app, 0.3);
  const focused = attribute(app, 'AXFocusedWindow');
  return focused !== null && $.CFEqual(focused, selected.window) ? selected : null;
}
function run() {
  const initial = read();
  if (!initial || JSON.stringify(Object.keys(initial).sort()) !== '["action"]' || initial.action !== 'inspect') return { status: 'invalid_input' };
  if (!$.AXIsProcessTrusted()) return { status: 'accessibility_unavailable' };
  const matches = scan();
  if (!matches.length) return { status: 'no_prompt' };
  // The original AX window and button references stay live across the two requests.
  const original = select(matches);
  if (!original) return { status: matches.length > 1 ? 'ambiguous_prompt' : 'unsupported_prompt' };
  emit({ status: 'pending', fingerprint: original.fingerprint, prompt: original.prompt });
  const request = read();
  if (!request || JSON.stringify(Object.keys(request).sort()) !== '["action","decision","fingerprint"]' || request.action !== 'respond') return { status: 'invalid_input' };
  if (['allow_once', 'deny'].indexOf(request.decision) < 0 || request.fingerprint !== original.fingerprint) return { status: 'stale_challenge' };
  const current = select(scan()), label = request.decision === 'allow_once' ? 'Allow' : 'Deny';
  if (!current || !$.CFEqual(original.window, current.window) || current.fingerprint !== original.fingerprint ||
      !$.CFEqual(original.buttons[label].element, current.buttons[label].element)) return { status: 'stale_challenge' };
  if (request.decision === 'allow_once' && original.prompt.requires_authentication) return { status: 'authentication_required' };
  pressed = true;
  if ($.AXUIElementPerformAction(current.buttons[label].element, $('AXPress')) !== 0) return { status: 'response_unconfirmed' };
  for (let i = 0; i < 5; i++) {
    $.NSThread.sleepForTimeInterval(0.1);
    if (!scan().some(entry => $.CFEqual(original.window, entry.window))) return { status: 'responded', decision: request.decision };
  }
  return { status: 'response_unconfirmed' };
}
try {
  const result = run();
  emit(pressed && result.status !== 'responded' ? { status: 'response_unconfirmed' } : result);
} catch (error) {
  const reason = String(error.message);
  emit({ status: pressed ? 'response_unconfirmed' :
    ['unsupported_prompt', 'invalid_input'].indexOf(reason) >= 0 ? reason : 'native_unavailable' });
}
undefined;
`;
