const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const runner = path.join(__dirname, 'low-resource-run.js');

for (const active of ['0', '1']) {
  test(
    `commit checks hold the queue even with priority inherited=${active}`,
    { timeout: 15000 },
    async t => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-queue-test-'));
      fs.mkdirSync(path.join(dir, 'checkout-one'));
      fs.mkdirSync(path.join(dir, 'checkout-two'));
      const command = path.join(dir, 'run-commit-typecheck.js');
      fs.writeFileSync(
        command,
        `
      const { spawnSync } = require('node:child_process');
      if (process.argv[2] === 'first') {
        const nested = spawnSync(process.execPath, [${JSON.stringify(runner)}, '--', process.execPath, '-e', 'process.exit(0)'], {
          env: { ...process.env, AGLIT_LOW_RESOURCE_SERIALIZE: '1' }, timeout: 3000
        });
        if (nested.status !== 0) process.exit(2);
        console.log('holding');
        process.stdin.resume();
        process.stdin.on('end', () => { console.log('released'); });
      } else console.log('second started');
    `
      );
      const children = [];
      t.after(() => {
        for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const env = {
        ...process.env,
        AGLIT_LOW_RESOURCE_ACTIVE: active,
        AGLIT_LOW_RESOURCE_LEASE_HELD: '0',
        AGLIT_LOW_RESOURCE_SERIALIZE: '',
        AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT: '0',
        AGLIT_LOW_RESOURCE_LOCK_ROOT: dir,
        AGLIT_CPU_IDLE_PERCENT_OVERRIDE: '0',
        AGLIT_LOW_RESOURCE_CPU_RESERVE_WAIT_MS: '0',
        AGLIT_LOW_RESOURCE_MEMORY_GUARD: '0',
      };
      const start = label => {
        const child = spawn(process.execPath, [runner, '--', process.execPath, command, label], {
          env,
          cwd: path.join(dir, label === 'first' ? 'checkout-one' : 'checkout-two'),
        });
        children.push(child);
        return child;
      };
      const first = start('first');
      const firstDone = once(first, 'exit');
      let firstOutput = '';
      await new Promise((resolve, reject) => {
        first.stdout.on('data', chunk => {
          firstOutput += chunk;
          if (firstOutput.includes('holding')) resolve();
        });
        first.on('error', reject);
        first.on('exit', code => {
          if (!firstOutput.includes('holding')) reject(new Error(`First check exited ${code}`));
        });
      });
      const second = start('second');
      const secondDone = once(second, 'exit');
      let secondOutput = '';
      second.stdout.on('data', chunk => {
        secondOutput += chunk;
      });
      await new Promise((resolve, reject) => {
        second.stderr.on('data', chunk => {
          if (String(chunk).includes('Waiting for finite-work lease')) resolve();
        });
        second.on('error', reject);
        second.on('exit', () => reject(new Error('Second check bypassed the lease')));
      });
      assert.equal(secondOutput, '');
      first.stdin.end();
      assert.equal((await firstDone)[0], 0);
      assert.equal((await secondDone)[0], 0);
      assert.match(secondOutput, /second started/);
    }
  );
}

test('does not admit a new job when CPU pressure shrinks capacity below an active second slot', { timeout: 20000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-cpu-slots-'));
  const secondSlot = path.join(dir, `aglit-low-resource-${os.userInfo().uid}-1.lock`);
  fs.mkdirSync(secondSlot);
  fs.writeFileSync(path.join(secondSlot, 'owner.json'), JSON.stringify({ pid: process.pid }));
  const child = spawn(
    process.execPath,
    [runner, '--', process.execPath, '-e', "console.log('started')"],
    {
      env: {
        ...process.env,
        AGLIT_LOW_RESOURCE_SERIALIZE: '1',
        AGLIT_LOW_RESOURCE_LOCK_ROOT: dir,
        AGLIT_CPU_IDLE_PERCENT_OVERRIDE: '0',
        AGLIT_LOW_RESOURCE_CPU_RESERVE_WAIT_MS: '0',
      },
    }
  );
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  await new Promise((resolve, reject) => {
    child.stderr.on('data', chunk => {
      if (String(chunk).includes('Waiting for finite-work lease')) resolve();
    });
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`Job exited before waiting: ${code}`)));
  });
  assert.equal(output, '');
  fs.rmSync(secondSlot, { recursive: true, force: true });
  assert.equal((await once(child, 'exit'))[0], 0);
  assert.match(output, /started/);
});
