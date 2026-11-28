// ws's optional native accelerators are never part of the notarized host closure.
// Their documented try/require boundary falls back to ws's pure JavaScript code.
throw new Error('Native WebSocket accelerator unavailable');
export {};
