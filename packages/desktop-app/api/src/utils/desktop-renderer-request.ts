/** Requests sent by the app window's own top frame: the person at the keyboard. */
const rendererRequests = new WeakSet<object>();
export const markDesktopRendererRequest = (req: object): void => { rendererRequests.add(req); };
export const isDesktopRendererRequest = (req: object): boolean => rendererRequests.has(req);
