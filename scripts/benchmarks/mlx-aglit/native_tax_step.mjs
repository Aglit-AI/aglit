// Invoke from cua_repl with its documented tab binding. All UI uses that tab.
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HOST = 'allen@aglit.ai';
const REMOTE = '/Users/aglit/Experiments/kimi-compression-20261102';
const PIPELINE = '/Users/allen/.aglit-ai/pipeline/local-mlx-benchmark';

async function command(program, args, timeout = 150000) {
  return await new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    child.stderr.on('data', chunk => { error = (error + chunk).slice(-2000); });
    const timer = setTimeout(() => child.kill('SIGTERM'), timeout);
    child.once('error', reason => { clearTimeout(timer); reject(reason); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0) reject(Error(`${program} exited ${code}: ${error}`));
      else resolve();
    });
  });
}

/** Await inside an active cua_repl call; unawaited UI work loses browser authority.
 * For long inference, split observe/predict/execute across tool calls instead.
 * Do not run alongside another Mike MLX job. */
export async function step(tab, request, directory, state, options = {}) {
  const frontend = new URL('./native_tax_frontend.mjs', import.meta.url);
  const revision = (await fs.stat(frontend)).mtimeMs;
  const { observe, execute } = await import(frontend.href + '?revision=' + revision);
  if (Object.keys(options).some(key => !['adapter', 'weightPatch'].includes(key)) ||
      options.adapter && options.weightPatch || options.adapter !== undefined &&
      !new RegExp('^' + REMOTE + '/[a-z0-9-]+/adapter$').test(options.adapter) ||
      options.weightPatch !== undefined && !new RegExp('^' + REMOTE + '/[a-z0-9-]+$').test(options.weightPatch))
    throw Error('Choose one existing task-owned adapter or direct weight patch');
  const root = path.resolve(directory);
  const name = path.basename(root);
  if (path.dirname(root) !== PIPELINE || !/^[a-z0-9-]{1,90}$/.test(name))
    throw Error('Use a new named benchmark directory directly under Pipeline');
  const round = state.round ?? 0;
  if (!Number.isInteger(round) || round < 0 || round >= 8) throw Error('Eight-step case limit reached');
  if (round === 0) await fs.mkdir(root, { mode: 0o700 });
  const stem = `${name}-${round}`;
  const prefix = path.join(root, stem);
  const snapshot = await observe(tab, request, prefix, state);
  const imageName=path.basename(snapshot.screenshot_path);
  if(![stem+'.jpg',stem+'.png'].includes(imageName))throw Error('Unexpected screenshot filename');
  await command('scp', ['-o', 'BatchMode=yes', prefix + '.json', snapshot.screenshot_path, `${HOST}:${REMOTE}/`]);
  // Paths contain only admitted ASCII stem characters; no model text enters a shell command.
  const prediction = `${REMOTE}/${stem}-prediction.json`;
  let inferenceError;
  try {
    await command('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', HOST,
      `${REMOTE}/venv/bin/python ${REMOTE}/native_tax_actor.py --model mlx-community/Qwen3.5-9B-4bit --readable-actions --input ${REMOTE}/${stem}.json --image ${REMOTE}/${imageName} --output ${prediction} --memory ${REMOTE}/${stem}-memory.jsonl${options.adapter ? ' --adapter ' + options.adapter : ''}${options.weightPatch ? ' --weight-patch ' + options.weightPatch : ''}`]);
  } catch (error) { inferenceError = error; }
  await command('scp', ['-o', 'BatchMode=yes', `${HOST}:${prediction}`, prefix + '-prediction.json']);
  const result = JSON.parse(await fs.readFile(prefix + '-prediction.json', 'utf8'));
  if (!['predicted', 'failed'].includes(result.status))
    throw Error('Inference outcome unknown; inspect the original remote process before another step');
  state.round = round + 1;
  let feedback;
  if(state.cancelled){
    feedback='Case canceled before model action dispatch';
  } else if (!result.parse_valid || result.status !== 'predicted') {
    feedback = result.error || String(inferenceError || 'Prediction invalid');
    state.history ??= [];
    state.history.push({ raw: result.raw, feedback });
  } else {
    try { feedback = await execute(tab, snapshot, result.command, state); }
    catch (error) {
      feedback = String(error);
      state.history ??= [];
      state.history.push({ command: result.command, feedback });
    }
  }
  const ui = typeof tab.getAXState==='function'?await tab.getAXState({emit:false}):await tab.playwright.domSnapshot();
  await fs.writeFile(prefix + '-after-ui.txt', ui, { flag: 'wx', mode: 0o600 });
  const after = await observe(tab, request, prefix + '-after', state);
  const unchanged = JSON.stringify(snapshot.observation) === JSON.stringify(after.observation);
  if (result.command?.a === 'c' && unchanged) {
    state.history ??= [];
    state.history.push({ feedback: 'Click returned, but current URL, page text and control facts are unchanged.' });
  }
  const report = { round, model: result.model, adapter: result.adapter, weight_patch: result.weight_patch, raw: result.raw, command: result.command,
    parse_valid: result.parse_valid, feedback, observed_facts_unchanged: unchanged, screenshot: after.screenshot_path,
    harness: 'MLX-VLM + native Chrome/Cua; NOT Aglit', requires_independent_review: true };
  await fs.writeFile(prefix + '-step.json', JSON.stringify({ ...report, state }, null, 2), { flag: 'wx', mode: 0o600 });
  return report;
}
