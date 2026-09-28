import { describe, expect, it } from '@jest/globals';

import { resolveWindowRelativeMeridianPoint } from './coordinates';

describe('resolveWindowRelativeMeridianPoint', () => {
  const bounds = { x: 120, y: 80, width: 1000, height: 700 };

  it('keeps OCR coordinates that are already window-relative', () => {
    expect(resolveWindowRelativeMeridianPoint({ x: 500, y: 640 }, bounds)).toEqual({
      x: 500,
      y: 640,
    });
  });

  it('converts OCR coordinates that include the screen window offset', () => {
    expect(resolveWindowRelativeMeridianPoint({ x: 620, y: 720 }, bounds)).toEqual({
      x: 500,
      y: 640,
    });
  });
});
