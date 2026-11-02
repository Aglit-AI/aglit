export const SKETCH_APP_ID = 'draw';
export const SKETCH_APP_NAME = 'Sketch';
export const SKETCH_WINDOW_NAME = 'Sketch Canvas';
export const SKETCH_CANVAS_ID_PREFIX = 'sketch-canvas';

const createSketchCanvasIdFallback = (): string =>
  `${SKETCH_CANVAS_ID_PREFIX}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const createSketchCanvasId = (): string => {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${SKETCH_CANVAS_ID_PREFIX}-${globalThis.crypto.randomUUID()}`;
  }
  return createSketchCanvasIdFallback();
};

const SKETCH_ICON_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
  <rect width="48" height="48" rx="12" fill="#0f172a" />
  <path d="M14 33l6.5 1.5L34 21a2.3 2.3 0 0 0 0-3.2l-3.3-3.3a2.3 2.3 0 0 0-3.2 0L14 28z" fill="none" stroke="#7dd3fc" stroke-width="2" stroke-linejoin="round"/>
  <path d="M23 19l6 6" stroke="#7dd3fc" stroke-width="2" stroke-linecap="round"/>
  <path d="M13 35h22" stroke="#7dd3fc" stroke-width="2" stroke-linecap="round"/>
</svg>
`;

export const SKETCH_APP_ICON = `data:image/svg+xml;utf8,${encodeURIComponent(SKETCH_ICON_SVG)}`;
