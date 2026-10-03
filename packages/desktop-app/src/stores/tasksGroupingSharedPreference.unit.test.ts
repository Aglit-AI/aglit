/** @jest-environment jsdom */
import { useTasksSurfaceStore } from './tasksSurfaceStore';

describe('shared Tasks grouping preference', () => {
  afterEach(() => {
    window.sessionStorage.clear();
    useTasksSurfaceStore.setState({ organizeByProjects: true, view: 'board' });
  });

  it('retains one grouping choice across board, list, calendar, location hydration and reload', () => {
    useTasksSurfaceStore.getState().setOrganizeByProjects(false);
    for (const view of ['board', 'list', 'timeline'] as const) {
      useTasksSurfaceStore.getState().setView(view);
      expect(useTasksSurfaceStore.getState().organizeByProjects).toBe(false);
    }
    useTasksSurfaceStore.getState().hydrateFromLocation();
    expect(useTasksSurfaceStore.getState().organizeByProjects).toBe(false);
    jest.resetModules();
    const restored = require('./tasksSurfaceStore') as typeof import('./tasksSurfaceStore');
    expect(restored.useTasksSurfaceStore.getState().organizeByProjects).toBe(false);
    restored.useTasksSurfaceStore.getState().setOrganizeByProjects(true);
    expect(window.sessionStorage.getItem('aglit:tasks:organize-by-projects:v1')).toBe('true');
  });
});
