/** Use the same native AX window-number binding as the signed capture helper.
 * System Events is not involved in bringing an already captured window forward. */
export function macNativeWindowFocusScript(target: {
  windowId: number; processId: number; appId: string;
}, diagnostics = false, performFocus = true): string {
  if (!Number.isSafeInteger(target.windowId) || target.windowId <= 0 || target.windowId > 0xffffffff ||
      !Number.isSafeInteger(target.processId) || target.processId <= 0 || target.processId > 0x7fffffff ||
      !/^[A-Za-z0-9_.-]{1,180}$/.test(target.appId)) {
    throw new Error('Exact native Mac window identity required');
  }
  return `ObjC.import('AppKit');
ObjC.import('ApplicationServices');
ObjC.bindFunction('_AXUIElementGetWindow', ['int', ['id', 'unsigned int *']]);
const target = ${JSON.stringify(target)};
let phase = 'identity';
function focusExactWindow() {
  function ownsWindow() {
    const info = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionIncludingWindow, target.windowId);
    const rows = info ? ObjC.castRefToObject(info) : null;
    for (let i = 0; rows && i < rows.count; i++) {
      const row = rows.objectAtIndex(i);
      if (Number(ObjC.unwrap(row.objectForKey('kCGWindowNumber'))) === target.windowId &&
          Number(ObjC.unwrap(row.objectForKey('kCGWindowOwnerPID'))) === target.processId) return true;
    }
    return false;
  }
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(target.processId);
  if (!app || app.isTerminated || !app.launchDate ||
      ObjC.unwrap(app.bundleIdentifier) !== target.appId || !ownsWindow()) return false;
  const birth = Number(app.launchDate.timeIntervalSince1970);
  function current() {
    const actual = $.NSRunningApplication.runningApplicationWithProcessIdentifier(target.processId);
    return actual && !actual.isTerminated && actual.launchDate &&
      Number(actual.launchDate.timeIntervalSince1970) === birth &&
      ObjC.unwrap(actual.bundleIdentifier) === target.appId && ownsWindow();
  }
  phase = 'window_lookup';
  const ax = $.AXUIElementCreateApplication(target.processId);
  if ($.AXUIElementSetMessagingTimeout(ax, 0.25) !== 0) return false;
  const values = Ref();
  if ($.AXUIElementCopyAttributeValue(ax, $('AXWindows'), values) !== 0) return false;
  const windows = ObjC.castRefToObject(values[0]);
  if (!windows || windows.count > 128) return false;
  const deadline = Date.now() + 2000;
  let selected = null;
  for (let i = 0; i < windows.count && Date.now() < deadline; i++) {
    const candidate = windows.objectAtIndex(i);
    const number = Ref();
    if ($._AXUIElementGetWindow(candidate, number) === 0 && Number(number[0]) === target.windowId) {
      if (selected) return false;
      selected = candidate;
    }
  }
  phase = 'exact_window';
  if (!selected || !current() || $.AXUIElementSetMessagingTimeout(selected, 0.25) !== 0) return false;
  const selectedPid = Ref();
  if ($.AXUIElementGetPid(selected, selectedPid) !== 0 || Number(selectedPid[0]) !== target.processId) return false;
  if (!${JSON.stringify(performFocus)}) {
    phase = 'verify_focused_window';
    if (!current()) return false;
    const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
    const focused = Ref();
    if (!front || Number(front.processIdentifier) !== target.processId ||
        $.AXUIElementCopyAttributeValue(ax, $('AXFocusedWindow'), focused) !== 0) return false;
    const number = Ref();
    return $._AXUIElementGetWindow(ObjC.castRefToObject(focused[0]), number) === 0 &&
      Number(number[0]) === target.windowId && current();
  }
  phase = 'raise';
  // AXRaise/activation receipts can be false for an already focused protected window.
  // Only the exact OS focused-window observation below establishes success.
  $.AXUIElementPerformAction(selected, $('AXRaise'));
  phase = 'activate';
  if (!current()) return false;
  app.activateWithOptions($.NSApplicationActivateIgnoringOtherApps);
  if (!current()) return false;
  // Background activation can leave the application's previous window selected.
  // Direct AX focus stays bound to the verified process and exact window handle.
  $.AXUIElementSetAttributeValue(ax, $('AXFrontmost'), $.kCFBooleanTrue);
  $.AXUIElementSetAttributeValue(selected, $('AXMain'), $.kCFBooleanTrue);
  $.AXUIElementSetAttributeValue(ax, $('AXFocusedWindow'), selected);
  if (!current()) return false;
  $.AXUIElementPerformAction(selected, $('AXRaise'));
  phase = 'verify_focused_window';
  // AX lookup/raise has its own bound; activation needs a fresh observation budget.
  const verificationDeadline = Date.now() + 2000;
  while (Date.now() < verificationDeadline) {
    if (!current()) return false;
    const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
    const focused = Ref();
    if (front && Number(front.processIdentifier) === target.processId &&
        $.AXUIElementCopyAttributeValue(ax, $('AXFocusedWindow'), focused) === 0) {
      const number = Ref();
      if ($._AXUIElementGetWindow(ObjC.castRefToObject(focused[0]), number) === 0 &&
          Number(number[0]) === target.windowId && current()) return true;
    }
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
  }
  return false;
}
const focused = focusExactWindow();
${diagnostics ? "JSON.stringify({ focused, phase });" : "focused;"}`;
}
