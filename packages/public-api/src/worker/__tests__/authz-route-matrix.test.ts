import { describe, expect, it } from '@jest/globals';
import fs from 'fs';
import path from 'path';

import { AUTHZ_ROUTE_MATRIX } from './authz-route-matrix';

const WORKER_ROUTE_SOURCES = [
  {
    worker: 'company-management-worker',
    filename: 'company-management-worker.ts',
  },
  {
    worker: 'user-management-worker',
    filename: 'user-management-worker.ts',
  },
] as const;

const MATRIX_DOC_PATH = path.resolve(__dirname, 'AUTHZ_MATRIX.md');

const extractProtectedRoutes = (filename: string): Array<{ method: string; path: string }> => {
  const source = fs.readFileSync(filename, 'utf8');
  const matches = source.matchAll(/app\.(get|post|put|patch|delete)\('([^']+)',\s*requireAuth\b/g);

  return Array.from(matches, match => ({
    method: match[1].toUpperCase(),
    path: match[2],
  }));
};

describe('authz route matrix', () => {
  it('records the authenticated session-transfer route', () => {
    expect(AUTHZ_ROUTE_MATRIX).toContainEqual(
      expect.objectContaining({
        worker: 'user-management-worker',
        method: 'GET',
        path: '/me/session-transfer',
      })
    );
  });

  it('covers every protected route in the audited workers exactly once', () => {
    const actualKeys = new Set<string>();
    for (const source of WORKER_ROUTE_SOURCES) {
      const filename = path.resolve(__dirname, '..', source.filename);
      for (const route of extractProtectedRoutes(filename)) {
        actualKeys.add(`${source.worker}:${route.method}:${route.path}`);
      }
    }

    const matrixKeys = AUTHZ_ROUTE_MATRIX.map(
      entry => `${entry.worker}:${entry.method}:${entry.path}`
    );

    expect(new Set(matrixKeys).size).toBe(matrixKeys.length);
    expect(new Set(actualKeys)).toEqual(new Set(matrixKeys));
  });

  it('keeps every matrix entry auditable and backed by an existing suite', () => {
    expect(fs.existsSync(MATRIX_DOC_PATH)).toBe(true);

    for (const entry of AUTHZ_ROUTE_MATRIX) {
      expect(entry.authn.trim().length).toBeGreaterThan(0);
      expect(entry.authz.trim().length).toBeGreaterThan(0);
      expect(entry.coveredBy.length).toBeGreaterThan(0);

      for (const suite of entry.coveredBy) {
        const suitePath = path.resolve(__dirname, suite);
        expect(fs.existsSync(suitePath)).toBe(true);
      }
    }
  });
});
