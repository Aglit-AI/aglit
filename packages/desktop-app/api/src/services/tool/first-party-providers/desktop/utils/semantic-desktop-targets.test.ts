import { extractVisibleDesktopTargets } from './semantic-desktop-targets';

describe('extractVisibleDesktopTargets', () => {
  it('returns labeled visible consent controls with actionable centers', () => {
    const targets = extractVisibleDesktopTargets(
      {
        role: 'AXWindow',
        children: [
          {
            role: 'AXCheckBox',
            title: 'Allow access to Google Drive',
            enabled: true,
            frame: { x: 120, y: 180, width: 240, height: 32 },
          },
          {
            role: 'AXButton',
            title: 'Continue',
            enabled: true,
            frame: { x: 420, y: 510, width: 100, height: 40 },
          },
        ],
      },
      { x: 100, y: 100, width: 500, height: 500 }
    );

    expect(targets).toEqual([
      expect.objectContaining({
        role: 'AXCheckBox',
        label: 'Allow access to Google Drive',
        action: 'toggle',
        center: { x: 240, y: 196 },
      }),
      expect.objectContaining({
        role: 'AXButton',
        label: 'Continue',
        action: 'click',
        center: { x: 470, y: 530 },
      }),
    ]);
  });

  it('excludes unlabeled, zero-size, and offscreen controls', () => {
    const targets = extractVisibleDesktopTargets(
      {
        role: 'window',
        children: [
          { role: 'button', frame: { x: 10, y: 10, width: 50, height: 20 } },
          { role: 'button', title: 'Hidden', frame: { x: 900, y: 900, width: 50, height: 20 } },
          { role: 'button', title: 'Zero', frame: { x: 10, y: 10, width: 0, height: 20 } },
        ],
      },
      { x: 0, y: 0, width: 400, height: 300 }
    );

    expect(targets).toEqual([]);
  });
});