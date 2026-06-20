/// <reference types="jest" />

import { applyAlwaysAllowedActionsForTool, filterInputSchemaByAllowedActions } from './tool-action-allowlist';

describe('tool-action-allowlist', () => {
  it('adds system always-allowed actions when p1_system has restricted actions', () => {
    const result = applyAlwaysAllowedActionsForTool('p1_system', ['wait_for_message']);

    expect(result).toEqual(
      expect.arrayContaining([
        'wait_for_message',
        'execute_tools',
      ])
    );
    expect(result).not.toEqual(
      expect.arrayContaining(['view_live_streams', 'expand_live_stream'])
    );
  });

  it('does not modify non-system tool allowlists', () => {
    const allowedActions = ['send_message'];
    const result = applyAlwaysAllowedActionsForTool('custom_web_chatgpt', allowedActions);

    expect(result).toBe(allowedActions);
    expect(result).toEqual(['send_message']);
  });

  it('keeps null allowlists unchanged', () => {
    expect(applyAlwaysAllowedActionsForTool('p1_system', null)).toBeNull();
  });

  it('prunes flattened custom-tool properties using per-action property map', () => {
    const schema = {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'search', 'play'] },
        query: { type: 'string', description: 'Search query' },
        url: { type: 'string', description: 'Navigation URL' },
        songId: { type: 'string', description: 'Song identifier' },
        windowId: { type: 'string', description: 'Shared browser window id' },
      },
      required: ['action', 'windowId'],
      additionalProperties: false,
    } as Record<string, unknown>;

    const result = filterInputSchemaByAllowedActions(schema, ['search'], {
      propertiesByAction: {
        open: ['action', 'url', 'windowId'],
        search: ['action', 'query', 'windowId'],
        play: ['action', 'songId', 'windowId'],
      },
    });

    const properties = (result?.properties ?? {}) as Record<string, unknown>;
    expect(Object.keys(properties).sort()).toEqual(['action', 'query', 'windowId']);
    expect((properties.action as { enum?: string[] }).enum).toEqual(['search']);
    expect(result?.required).toEqual(['action', 'windowId']);
  });

  it('keeps shared and relevant fields across multiple allowed actions', () => {
    const schema = {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'search', 'play'] },
        query: { type: 'string' },
        url: { type: 'string' },
        songId: { type: 'string' },
        windowId: { type: 'string' },
      },
      required: ['action', 'windowId'],
      additionalProperties: false,
    } as Record<string, unknown>;

    const result = filterInputSchemaByAllowedActions(schema, ['open', 'search'], {
      propertiesByAction: {
        open: ['action', 'url', 'windowId'],
        search: ['action', 'query', 'windowId'],
        play: ['action', 'songId', 'windowId'],
      },
    });

    const properties = (result?.properties ?? {}) as Record<string, unknown>;
    expect(Object.keys(properties).sort()).toEqual(['action', 'query', 'url', 'windowId']);
    expect((properties.action as { enum?: string[] }).enum).toEqual(['open', 'search']);
    expect(result?.required).toEqual(['action', 'windowId']);
  });

  it('collapses MCP custom-tool schema to an agent-allowed action subset', () => {
    const schema = {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['search_tracks', 'create_playlist'],
          description: 'Action to perform on Music tool.',
        },
        query: { type: 'string', description: 'Search query text.' },
        playlistName: { type: 'string', description: 'Playlist name for create action.' },
        windowId: { type: 'string', description: 'Shared browser window id.' },
      },
      required: ['action', 'windowId', 'playlistName'],
      additionalProperties: false,
    } as Record<string, unknown>;

    const result = filterInputSchemaByAllowedActions(schema, ['search_tracks'], {
      propertiesByAction: {
        search_tracks: ['action', 'query', 'windowId'],
        create_playlist: ['action', 'playlistName', 'windowId'],
      },
    });

    const properties = (result?.properties ?? {}) as Record<string, unknown>;
    expect(Object.keys(properties).sort()).toEqual(['action', 'query', 'windowId']);
    expect((properties.action as { enum?: string[] }).enum).toEqual(['search_tracks']);
    expect((properties.query as { description?: string }).description).toContain('Search query');
    expect(properties.playlistName).toBeUndefined();
    expect(result?.required).toEqual(['action', 'windowId']);
  });

  it('forces explicit action enum even when source schema only declares action as string', () => {
    const schema = {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'Action to perform on the tool.',
        },
        query: { type: 'string' },
        windowId: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    } as Record<string, unknown>;

    const result = filterInputSchemaByAllowedActions(schema, ['search_tracks', 'open'], {
      propertiesByAction: {
        search_tracks: ['action', 'query', 'windowId'],
        open: ['action', 'windowId'],
      },
    });

    const properties = (result?.properties ?? {}) as Record<string, unknown>;
    expect((properties.action as { enum?: string[] }).enum).toEqual(['search_tracks', 'open']);
  });
});
