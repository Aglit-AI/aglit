/** Decode completion evidence without treating a missing CDP response as evaluated null. */
export function decodeRuntimeEvaluation(
  response: any
): { ok: true; result: any } | { ok: false; error: string } {
  if (response?.exceptionDetails) {
    const details = response.exceptionDetails;
    return {
      ok: false,
      error:
        details.exception?.description ||
        (typeof details.exception?.value === 'string' ? details.exception.value : '') ||
        details.text ||
        'Runtime evaluation failed',
    };
  }
  const remote = response?.result;
  if (!remote || typeof remote.type !== 'string') {
    return {
      ok: false,
      error: 'Runtime.evaluate returned no remote object; script outcome is unknown.',
    };
  }
  if (remote.type === 'undefined') return { ok: true, result: undefined };
  if (Object.prototype.hasOwnProperty.call(remote, 'value'))
    return { ok: true, result: remote.value };
  if (Object.prototype.hasOwnProperty.call(remote, 'unserializableValue')) {
    return { ok: true, result: remote.unserializableValue };
  }
  return {
    ok: false,
    error: 'Runtime.evaluate returned no value by value; script outcome is unknown.',
  };
}
