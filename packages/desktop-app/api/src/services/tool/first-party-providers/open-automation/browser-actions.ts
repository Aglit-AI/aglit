const actionFields = {
  click: ['x', 'y'],
  move: ['x', 'y'],
  drag: ['x', 'y', 'end_x', 'end_y'],
  scroll: ['x', 'y', 'delta_x', 'delta_y'],
  type: ['text'],
} as const;

type BrowserAction = keyof typeof actionFields;

export function browserActionFields(action: unknown): readonly string[] | undefined {
  if (typeof action !== 'string' || !Object.hasOwn(actionFields, action)) return;
  return actionFields[action as BrowserAction];
}

const labels: Record<BrowserAction, string> = {
  click: 'Click', move: 'Move pointer', drag: 'Drag', scroll: 'Scroll', type: 'Type text',
};

export function prepareBrowserAction(args: Record<string, unknown>, receiptPrefix: string) {
  const action = args.action as BrowserAction;
  const fields = actionFields[action];
  if (typeof args.tab_id !== 'string' || !/^[1-9][0-9]{0,15}$/.test(args.tab_id) ||
      !Number.isSafeInteger(Number(args.tab_id))) throw Error('Use an exact Chrome tab ID already bound to this session.');
  for (const field of fields) {
    const value = args[field];
    if (field === 'text') {
      if (typeof value !== 'string' || !value.length || value.length > 16000)
        throw Error('Browser typing requires 1–16000 characters.');
    } else if (typeof value !== 'number' || !Number.isFinite(value) ||
        (field.startsWith('delta_') ? Math.abs(value) > 10000 : value < 0 || value > 100000)) {
      throw Error('Invalid browser viewport coordinates or wheel deltas.');
    }
  }
  const x = args.x as number, y = args.y as number;
  const endX = args.end_x as number, endY = args.end_y as number;
  const deltaX = args.delta_x as number, deltaY = args.delta_y as number;
  if (action === 'scroll' && deltaX === 0 && deltaY === 0) throw Error('Provide a nonzero browser wheel delta.');
  const mouse = (type: string, params: Record<string, unknown>) =>
    'await send("Input.dispatchMouseEvent", ' + JSON.stringify({ type, ...params }) + ');';
  const press = mouse('mousePressed', { x, y, button: 'left', buttons: 1, clickCount: 1 });
  const release = (x: number, y: number) => mouse('mouseReleased', { x, y, button: 'left', buttons: 0, clickCount: 1 });
  const point = { x, y };
  const input = {
    click: mouse('mouseMoved', point) + press + release(x, y),
    move: mouse('mouseMoved', point),
    drag: mouse('mouseMoved', point) + press + 'try {' +
      Array.from({ length: 8 }, (_, i) => mouse('mouseMoved', {
        x: x + (endX - x) * (i + 1) / 8, y: y + (endY - y) * (i + 1) / 8,
        button: 'left', buttons: 1,
      })).join('') + '} finally {' + release(endX, endY) + '}',
    scroll: mouse('mouseWheel', { x, y, deltaX, deltaY }),
    type: 'await send("Input.insertText", ' + JSON.stringify({ text: args.text }) + ');',
  }[action];
  const focusExpression = `(() => {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    if (!element || element === document.body || element === document.documentElement) return null;
    const {left, top, width, height} = element.getBoundingClientRect();
    return {left, top, width, height};
  })()`;
  const code = `(async () => {
    const browser = await cua.getBrowser();
    const tab = browser.tabs.get(${JSON.stringify(args.tab_id)});
    const send = (method, params) => tab.cdp.send(method, params);
    ${action !== 'type' ? `
    const viewport = (await send('Page.getLayoutMetrics')).cssVisualViewport;
    if (!viewport || ${x} >= viewport.clientWidth || ${y} >= viewport.clientHeight
        ${action === 'drag' ? `|| ${endX} >= viewport.clientWidth || ${endY} >= viewport.clientHeight` : ''})
      throw Error('Browser action is outside the current viewport. Capture the tab again.');
    ` : ''}
    ${input}
    let frame;
    try {
      // Let the input reach the compositor before measuring and capturing the tab.
      await new Promise(resolve => setTimeout(resolve, ${action === 'scroll' ? 180 : 70}));
      const viewport = await send('Page.getLayoutMetrics').then(metrics => metrics.cssVisualViewport, () => null);
      const focus = ${action === 'type' ? `await tab.playwright.evaluate(${JSON.stringify(focusExpression)}).catch(() => null)` : 'null'};
      await tab.getScreenshot();
      frame = {viewport, focus};
    } catch {
      // The mutation has already completed. Do not retry it to obtain evidence.
    }
    nodeRepl.write(${JSON.stringify(receiptPrefix)} + JSON.stringify({tabId:tab.id, frame}));
    nodeRepl.write(frame ? ${JSON.stringify(labels[action] + ' completed.')} : ${JSON.stringify(labels[action] + ' completed. Screenshot unavailable.')});
  })()`;
  return { code, title: labels[action] };
}

export function browserActionMarker(args: Record<string, any>, frame: any) {
  const { clientWidth: width, clientHeight: height, offsetX, offsetY } = frame?.viewport ?? {};
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
      !Number.isFinite(offsetX) || !Number.isFinite(offsetY)) return;
  const viewport = { width, height };
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  if (args.action === 'type') {
    const { left, top, width: fieldWidth, height: fieldHeight } = frame?.focus ?? {};
    if (![left, top, fieldWidth, fieldHeight].every(Number.isFinite)) return;
    const x = clamp((left - offsetX) / width), y = clamp((top - offsetY) / height);
    const right = clamp((left + fieldWidth - offsetX) / width);
    const bottom = clamp((top + fieldHeight - offsetY) / height);
    if (right <= x || bottom <= y) return;
    return { viewport, kind: 'type', x, y, width: right - x, height: bottom - y };
  }
  const x = clamp(args.x / width), y = clamp(args.y / height);
  if (args.action === 'drag') return { viewport, kind: 'drag', x, y, endX: clamp(args.end_x / width), endY: clamp(args.end_y / height) };
  if (args.action === 'scroll') {
    const magnitude = Math.hypot(args.delta_x, args.delta_y);
    return { viewport, kind: 'scroll', x, y, dx: args.delta_x / magnitude, dy: args.delta_y / magnitude };
  }
  return { viewport, kind: args.action, x, y };
}
