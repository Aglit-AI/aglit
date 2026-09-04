import sharp from 'sharp';

import {
  applyBrowserListingSnapshots,
  captureBrowserListingSnapshots,
  composeWindowAlbumBuffer,
  cropTabStripBuffer,
  matchListedWindowsToOsWindows,
  windowsFromTabs,
} from './browser-listing-snapshots';
import type { EnumeratedWindow } from '../../../core/window';

const makeOsWindow = (
  overrides: Partial<EnumeratedWindow> & Pick<EnumeratedWindow, 'id' | 'title'>
): EnumeratedWindow => ({
  appName: 'Google Chrome',
  appId: 'com.google.Chrome',
  ownerName: 'Google Chrome',
  isOnScreen: true,
  bounds: { x: 0, y: 0, width: 1280, height: 800 },
  ...overrides,
});

const solidImage = async (width: number, height: number, color: { r: number; g: number; b: number }) =>
  await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: color,
    },
  })
    .png()
    .toBuffer();

describe('browser listing snapshots',
  () => {
    it('matches listed windows to OS windows by active tab title',
      () => {
        const matches = matchListedWindowsToOsWindows(
          [
            { browserWindowId: 44, activeTabTitle: 'Aglit Workspace', totalTabs: 2 },
            { browserWindowId: 45, activeTabTitle: 'Example Org', totalTabs: 1 },
          ],
          [
            makeOsWindow({ id: 'os-2', title: 'Example Org' }),
            makeOsWindow({ id: 'os-1', title: 'Aglit Workspace' }),
          ]
        );

        expect(matches).toEqual([
          expect.objectContaining({
            listed: expect.objectContaining({ browserWindowId: 44 }),
            osWindow: expect.objectContaining({ id: 'os-1' }),
          }),
          expect.objectContaining({
            listed: expect.objectContaining({ browserWindowId: 45 }),
            osWindow: expect.objectContaining({ id: 'os-2' }),
          }),
        ]);
      }
    );

    it('groups tabs into native windows',
      () => {
        expect(
          windowsFromTabs([
            { windowId: 7, title: 'Inbox', url: 'https://mail.example/', isActive: true },
            { windowId: 7, title: 'Docs', url: 'https://docs.example/', isActive: false },
            { windowId: 9, title: 'News', url: 'https://news.example/', isActive: true },
          ])
        ).toEqual([
          {
            browserWindowId: 7,
            totalTabs: 2,
            activeTabTitle: 'Inbox',
            activeTabUrl: 'https://mail.example/',
          },
          {
            browserWindowId: 9,
            totalTabs: 1,
            activeTabTitle: 'News',
            activeTabUrl: 'https://news.example/',
          },
        ]);
      }
    );

    it('crops a tab strip from the top of a window snapshot',
      async () => {
        const source = await solidImage(640, 400, { r: 20, g: 80, b: 180 });
        const cropped = await cropTabStripBuffer(source);
        const metadata = await sharp(cropped).metadata();

        expect(metadata.format).toBe('webp');
        expect(metadata.width).toBe(960);
        expect(metadata.height).toBe(120);
      }
    );

    it('composes a non-empty photo-album thumbnail',
      async () => {
        const album = await composeWindowAlbumBuffer([
          await solidImage(320, 200, { r: 220, g: 80, b: 60 }),
          await solidImage(320, 200, { r: 40, g: 160, b: 90 }),
        ]);
        const metadata = await sharp(album).metadata();
        const stats = await sharp(album).stats();

        expect(metadata.format).toBe('webp');
        expect((metadata.width ?? 0) > 320).toBe(true);
        expect((metadata.height ?? 0) > 200).toBe(true);
        expect(Math.max(...stats.channels.slice(0, 3).map(channel => channel.stdev))).toBeGreaterThan(
          2
        );
      }
    );

    it('writes session-scoped window and tab-strip assets',
      async () => {
        const written = new Map<string, Buffer>();
        const snapshots = await captureBrowserListingSnapshots(
          {
            kind: 'windows',
            windows: [{ browserWindowId: 44, activeTabTitle: 'Aglit Workspace', totalTabs: 2 }],
            context: { id: 'exec-1', agentId: 'aglit-agle-agent', sessionId: 'session-1' },
            agentId: 'aglit-agle-agent',
          },
          {
            enumerateWindows: async () => [
              makeOsWindow({ id: 'os-1', title: 'Aglit Workspace', windowNumber: 11 }),
            ],
            captureWindow: async () => await solidImage(640, 400, { r: 30, g: 120, b: 200 }),
            mkdir: async () => undefined,
            writeFile: async (filePath, data) => {
              written.set(filePath, data);
            },
            now: () => 123,
          }
        );

        expect(snapshots.windowPreviews).toHaveLength(1);
        expect(snapshots.windowPreviews[0]?.sessionAssetUri).toMatch(
          /^\/session-assets\/aglit-agle-agent\/session-1\/browser\/listings\/window-123-0\.webp$/
        );
        expect(snapshots.windowPreviews[0]?.tabStripSessionAssetUri).toMatch(
          /tabs-123-0\.webp$/
        );
        expect(snapshots.albumSessionAssetUri).toMatch(/window-album-123\.webp$/);
        expect(written.size).toBe(3);
      }
    );

    it('attaches album proof onto the tool result',
      () => {
        const shaped = applyBrowserListingSnapshots(
          {
            content: [{ type: 'text', text: '{"action":"list_windows"}' }],
            isError: false,
            _meta: {
              windows: [{ browserWindowId: 44, totalTabs: 2 }],
            },
          },
          {
            windowPreviews: [
              {
                browserWindowId: 44,
                sessionAssetUri: '/session-assets/aglit-agle-agent/session-1/browser/listings/window.webp',
                tabStripSessionAssetUri:
                  '/session-assets/aglit-agle-agent/session-1/browser/listings/tabs.webp',
              },
            ],
            albumSessionAssetUri:
              '/session-assets/aglit-agle-agent/session-1/browser/listings/window-album.webp',
          },
          'windows'
        );

        expect(shaped._meta).toMatchObject({
          imageAssetUri:
            '/session-assets/aglit-agle-agent/session-1/browser/listings/window-album.webp',
          windows: [
            {
              browserWindowId: 44,
              sessionAssetUri:
                '/session-assets/aglit-agle-agent/session-1/browser/listings/window.webp',
            },
          ],
        });
        expect(shaped.content?.some(entry => entry.type === 'resource_link')).toBe(true);
      }
    );
  }
);
