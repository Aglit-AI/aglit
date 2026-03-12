let runtime;
try {
  runtime = await import('./index.ts');
} catch {
  runtime = await import('../dist/index.js');
}

export const TestHarness = runtime.TestHarness;
export default runtime;
