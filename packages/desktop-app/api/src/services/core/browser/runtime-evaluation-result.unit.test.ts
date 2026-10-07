import { decodeRuntimeEvaluation } from './runtime-evaluation-result';

describe('Runtime.evaluate completion evidence', () => {
  it.each([undefined, {}, { result: null }, { result: { type: 'object' } }])(
    'rejects missing evidence: %j',
    response => {
      expect(decodeRuntimeEvaluation(response).ok).toBe(false);
    }
  );
  it.each([null, false, 0, '', { elements: [] }])('preserves explicit value: %j', value => {
    expect(decodeRuntimeEvaluation({ result: { type: typeof value, value } })).toEqual({
      ok: true,
      result: value,
    });
  });
  it('preserves undefined and unserializable completion values', () => {
    expect(decodeRuntimeEvaluation({ result: { type: 'undefined' } })).toEqual({
      ok: true,
      result: undefined,
    });
    expect(
      decodeRuntimeEvaluation({ result: { type: 'number', unserializableValue: 'NaN' } })
    ).toEqual({ ok: true, result: 'NaN' });
  });
  it('preserves precise renderer exceptions before considering the result', () => {
    expect(
      decodeRuntimeEvaluation({
        exceptionDetails: {
          exception: { description: 'Execution context destroyed: fixture' },
          text: 'Uncaught',
        },
        result: { type: 'undefined' },
      })
    ).toEqual({ ok: false, error: 'Execution context destroyed: fixture' });
  });
});
