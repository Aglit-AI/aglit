'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { version } = require('./package.json');

async function main(step) {
  const home = os.homedir();
  const profile = path.join(home, '.aglit-ai', 'pipeline', 'pdev', 'Aglit Computer Use', 'profile', 'pipelines');
  const { AGLIT_PIPELINE_RESULT_FILE: result, AGLIT_PIPELINE_RUN_ID: runId, AGLIT_PIPELINE_SOURCE_COMMIT: commit } = process.env;
  assert(result && path.resolve(result).startsWith(profile + path.sep), 'Run only on the dedicated source Dev controller');
  assert.match(runId, /^[a-f0-9-]{36}$/);
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.match(version, /^0\.0\.[1-9]\d{0,7}$/);
  const revision = Number(version.split('.')[2]);
  const root = path.join(home, '.aglit-ai', 'pipeline-rehearsal');
  const published = path.join(root, 'published');
  const run = path.join(root, 'runs', runId);
  const artifact = path.join(run, 'artifact.json');
  const record = { version, revision, runId, commit };
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o400 });
  const releases = () => fs.readdirSync(published).filter(name => /^[1-9]\d*\.json$/.test(name)).map(name => read(path.join(published, name)));
  const latest = () => Math.max(0, ...releases().map(item => item.revision));
  const staged = path.join(published, `${revision}.json`);
  const cli = suffix => path.join(published, `${suffix}.cli.json`);
  console.log(`${new Date().toISOString()} ${step} start ${version} ${runId}`);
  switch (step) {
    case 'build':
      await sleep(60_000);
      fs.mkdirSync(run, { recursive: true, mode: 0o700 });
      write(artifact, record);
      break;
    case 'staging':
      assert.deepEqual(read(artifact), record);
      fs.mkdirSync(published, { recursive: true, mode: 0o700 });
      for (const older of releases()) assert.deepEqual(read(cli(older.revision)), older, 'Staging started before an older Publish CLI finished');
      await sleep(90_000);
      assert(revision > latest(), 'Refusing to publish an older or already published version');
      write(staged, record);
      break;
    case 'verify':
      await sleep(10_000);
      assert.deepEqual(read(staged), read(artifact));
      assert.equal(revision, latest());
      break;
    case 'publish-cli':
      await sleep(20_000);
      assert.deepEqual(read(staged), record);
      assert.equal(revision, latest(), 'Newer Staging started before Publish CLI finished');
      write(cli(revision), record);
      break;
    case 'build-production':
      await sleep(1_000);
      break;
    case 'production':
      throw Error('The rehearsal must remain parked at Production');
    default:
      throw Error('Unknown rehearsal step');
  }
  console.log(`${new Date().toISOString()} ${step} finished ${version} ${runId}`);
}

main(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
