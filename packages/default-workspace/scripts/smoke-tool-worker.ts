import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

type WorkerPayload = {
  entrypoint: string;
  argv: string[];
  env: NodeJS.ProcessEnv;
};

const payload = workerData as WorkerPayload;

let stdout = '';
let stderr = '';
let exitCode = 0;
let finished = false;
let sawExplicitExit = false;

const finish = () => {
  if (finished) return;
  finished = true;
  parentPort?.postMessage({
    exitCode,
    stdout,
    stderr,
  });
};

const originalStdoutWrite = process.stdout.write.bind(process.stdout);
const originalStderrWrite = process.stderr.write.bind(process.stderr);
const originalProcessExit = process.exit.bind(process);

process.stdout.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
  stdout += String(chunk ?? '');
  if (typeof encoding === 'function') {
    encoding();
  } else if (typeof callback === 'function') {
    callback();
  }
  return true;
}) as typeof process.stdout.write;

process.stderr.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
  stderr += String(chunk ?? '');
  if (typeof encoding === 'function') {
    encoding();
  } else if (typeof callback === 'function') {
    callback();
  }
  return true;
}) as typeof process.stderr.write;

process.exit = ((code?: number) => {
  exitCode = code ?? exitCode;
  sawExplicitExit = true;
  finish();
  return undefined as never;
}) as typeof process.exit;

Object.assign(process.env, payload.env);
process.argv = [process.execPath, payload.entrypoint, ...payload.argv];

process.once('beforeExit', () => {
  finish();
});

const run = async () => {
  try {
    await import(pathToFileURL(payload.entrypoint).href);
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (sawExplicitExit || stdout.length > 0 || stderr.length > 0 || process.exitCode != null) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    exitCode = exitCode || 1;
    stderr += `${message}\n`;
  } finally {
    finish();
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
    process.exit = originalProcessExit;
  }
};

void run();
