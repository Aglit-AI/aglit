export function redactCodexDiagnostic(value: string): string;
export function createCodexDiagnosticFilter(diagnosticLevel?: string): { shouldSkip(line: string): boolean };
export function extractFinalCodexMessage(rawOutput: string): string;
