/// <reference types="jest" />
/**
 * javascript-expression-utils.test.ts
 *
 * Unit tests for JavaScript expression utilities.
 */

import { ensureFinalExpressionReturns, wrapBrowserScript } from './javascript-expression-utils';

describe('ensureFinalExpressionReturns', () => {
  it('adds a return for trailing expression statements', () => {
    const original = `
      const images = Array.from(document.querySelectorAll('img'));
      images.map(img => img.src);
    `;
    const { code, addedImplicitReturn } = ensureFinalExpressionReturns(original);

    expect(addedImplicitReturn).toBe(true);
    expect(code).toContain('return images.map(img => img.src);');
  });

  it('leaves code unchanged when an explicit return exists', () => {
    const original = `
      const headline = document.querySelector('h1');
      return headline?.textContent?.trim();
    `;
    const result = ensureFinalExpressionReturns(original);

    expect(result.addedImplicitReturn).toBe(false);
    expect(result.code).toBe(original);
  });

  it('ignores trailing statements that are not expressions', () => {
    const original = `
      const images = document.querySelectorAll('img');
      const total = images.length;
    `;
    const result = ensureFinalExpressionReturns(original);

    expect(result.addedImplicitReturn).toBe(false);
    expect(result.code).toBe(original);
  });

  it('handles scripts without semicolons', () => {
    const original = `
      const links = [...document.querySelectorAll('a')]
      links.length
    `;
    const result = ensureFinalExpressionReturns(original);

    expect(result.addedImplicitReturn).toBe(true);
    expect(result.code).toContain('return links.length;');
  });

  it('returns original code if parsing fails', () => {
    const original = `
      const broken = (
    `;
    const result = ensureFinalExpressionReturns(original);

    expect(result.addedImplicitReturn).toBe(false);
    expect(result.code).toBe(original);
  });
});

describe('wrapBrowserScript', () => {
  it('keeps synchronous click scripts synchronous', () => {
    const script = wrapBrowserScript('return document.querySelector("button")?.click();');
    expect(script).toMatch(/^\(\(\) =>/);
    expect(script).not.toContain('async () =>');
  });

  it('allows scripts with await to remain asynchronous', () => {
    const script = wrapBrowserScript('return await Promise.resolve(42);');
    expect(script).toMatch(/^\(async \(\) =>/);
  });
});
