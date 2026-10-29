/** A closed AX operation for Apple's English Keychain access dialog. The
 * permanent "Always Allow" control is never an actionable target. */
export const macSystemPromptProgram = String.raw`
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
ObjC.bindFunction('_AXUIElementGetWindow', ['int', ['id', 'unsigned int *']]);
function run(argv) {
  const request = JSON.parse(argv[0]);
  const unavailable = reason => ({status:'unavailable', reason:reason});
  function attribute(element, name) {
    const value = Ref();
    if ($.AXUIElementCopyAttributeValue(element, $(name), value) !== 0) throw Error('AX unavailable');
    return ObjC.castRefToObject(value[0]);
  }
  function text(element, name) {
    const value = attribute(element, name);
    const result = value ? ObjC.unwrap(value) : '';
    if (typeof result !== 'string' || result.length > 2000) throw Error('Bounded AX text required');
    return result;
  }
  function current() {
    if (!$.AXIsProcessTrusted()) return {result:unavailable('accessibility_permission_required')};
    const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.apple.SecurityAgent');
    if (apps.count === 0) return {result:{status:'none'}};
    if (apps.count !== 1) return {result:unavailable('ambiguous_prompt')};
    const app = apps.objectAtIndex(0);
    if (app.isTerminated || !app.launchDate ||
        ObjC.unwrap(app.executableURL.path) !== '/System/Library/CoreServices/SecurityAgent.app/Contents/MacOS/SecurityAgent')
      return {result:unavailable('unsupported_prompt')};
    const pid = Number(app.processIdentifier), birth = Number(app.launchDate.timeIntervalSince1970);
    const ax = $.AXUIElementCreateApplication(pid);
    if ($.AXUIElementSetMessagingTimeout(ax, 0.2) !== 0) throw Error('AX timeout unavailable');
    const windows = attribute(ax, 'AXWindows');
    if (!windows || windows.count === 0) return {result:{status:'none'}};
    if (windows.count !== 1) return {result:unavailable('ambiguous_prompt')};
    const window = windows.objectAtIndex(0), number = Ref();
    if ($._AXUIElementGetWindow(window, number) !== 0 || Number(number[0]) <= 0) throw Error('Window identity unavailable');
    const windowId = Number(number[0]), buttons = [], messages = [];
    let remaining = 256, credential = false;
    function visit(element, depth) {
      if (--remaining < 0 || depth > 12) throw Error('AX tree too large');
      if ($.AXUIElementSetMessagingTimeout(element, 0.2) !== 0) throw Error('AX timeout unavailable');
      const role = text(element, 'AXRole');
      // No field contents, passwords or other credentials are ever read.
      if (role === 'AXTextField' || role === 'AXTextArea') credential = true;
      if (role === 'AXButton') buttons.push({element:element, title:text(element,'AXTitle')});
      if (role === 'AXStaticText') messages.push(text(element,'AXValue'));
      const values = Ref();
      const error = $.AXUIElementCopyAttributeValue(element, $('AXChildren'), values);
      if (error === -25205) return; // AXErrorAttributeUnsupported on a leaf.
      if (error !== 0) throw Error('AX children unavailable');
      const children = ObjC.castRefToObject(values[0]);
      for (let i = 0; children && i < children.count; i++) visit(children.objectAtIndex(i), depth + 1);
    }
    visit(window, 0);
    if (credential) return {result:unavailable('credential_required')};
    const titles = buttons.map(button => button.title).sort();
    if (JSON.stringify(titles) !== JSON.stringify(['Allow','Always Allow','Deny']))
      return {result:unavailable('unsupported_prompt')};
    if (buttons.some(button => !Boolean(ObjC.unwrap(attribute(button.element,'AXEnabled')))))
      return {result:unavailable('unsupported_prompt')};
    const summary = messages.join('\n');
    // Explicit Keychain request, not an arbitrary three-button system dialog.
    if (!/keychain/i.test(summary) || !/access/i.test(summary) || summary.length > 2000)
      return {result:unavailable('unsupported_prompt')};
    const identity = JSON.stringify({pid:pid,birth:birth,windowId:windowId,
      title:text(window,'AXTitle'),messages:messages,buttons:titles});
    return {result:{status:'prompt',kind:'keychain_access',summary:summary,identity:identity},
      window:window, pid:pid, windowId:windowId, buttons:buttons};
  }
  try {
    if (Object.keys(request).sort().join(',') !== (request.operation === 'inspect' ? 'operation' : 'expected,operation,response') ||
        !['inspect','respond'].includes(request.operation) ||
        (request.operation === 'respond' && (typeof request.expected !== 'string' ||
          request.expected.length > 16000 || !['allow_once','deny'].includes(request.response)))) throw Error('Closed request required');
    let observed = current();
    if (request.operation === 'inspect') return JSON.stringify(observed.result);
    if (observed.result.status !== 'prompt' || observed.result.identity !== request.expected)
      return JSON.stringify(unavailable(observed.result.status === 'unavailable' ? observed.result.reason : 'prompt_changed'));
    const wanted = request.response === 'allow_once' ? 'Allow' : 'Deny';
    // Reacquire the entire original dialog immediately before one AXPress.
    observed = current();
    if (observed.result.status !== 'prompt' || observed.result.identity !== request.expected)
      return JSON.stringify(unavailable('prompt_changed'));
    const button = observed.buttons.filter(value => value.title === wanted);
    if (button.length !== 1 || $.AXUIElementPerformAction(button[0].element,$('AXPress')) !== 0)
      return JSON.stringify(unavailable('prompt_dismissal_unverified'));
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const values = Ref();
      const ax = $.AXUIElementCreateApplication(observed.pid);
      const error = $.AXUIElementCopyAttributeValue(ax,$('AXWindows'),values);
      const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(observed.pid);
      if (!app || app.isTerminated) return JSON.stringify({status:'responded'});
      if (error === 0) {
        const windows = ObjC.castRefToObject(values[0]);
        let original = false;
        for (let i=0; windows && i<windows.count; i++) {
          const number = Ref();
          if ($._AXUIElementGetWindow(windows.objectAtIndex(i),number) !== 0) throw Error('Window verification unavailable');
          if (Number(number[0]) === observed.windowId) original = true;
        }
        if (!original) return JSON.stringify({status:'responded'});
      }
      $.NSThread.sleepForTimeInterval(0.05);
    }
    return JSON.stringify(unavailable('prompt_dismissal_unverified'));
  } catch (_) { return JSON.stringify(unavailable('native_helper_unavailable')); }
}
`;
