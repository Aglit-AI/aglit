#!/usr/bin/env node
const { execFileSync } = require('child_process');
const os = require('os');

const projectRoot = process.env.AGLIT_VM_GUARDIAN_PROJECT_ROOT || process.cwd();
const intervalMs = Math.max(
  1000,
  Number.parseInt(process.env.AGLIT_VM_GUARDIAN_INTERVAL_MS || '5000', 10)
);
const loadRatioThreshold = Number.parseFloat(process.env.AGLIT_VM_GUARDIAN_LOAD_RATIO || '0.9');
const minFreeMemMb = Number.parseFloat(process.env.AGLIT_VM_GUARDIAN_MIN_FREE_MEM_MB || '1024');
const heavyNice = Number.parseInt(process.env.AGLIT_VM_GUARDIAN_HEAVY_NICE || '20', 10);
const managedDeployNice = Number.parseInt(
  process.env.AGLIT_VM_GUARDIAN_MANAGED_DEPLOY_NICE || '20',
  10
);
const streamNice = Number.parseInt(process.env.AGLIT_VM_GUARDIAN_STREAM_NICE || '-5', 10);
const appControlNice = Number.parseInt(process.env.AGLIT_VM_GUARDIAN_APP_CONTROL_NICE || '-2', 10);
const appWorkerNice = Number.parseInt(process.env.AGLIT_VM_GUARDIAN_APP_WORKER_NICE || '0', 10);
const chromeHelperNice =
  process.env.AGLIT_VM_GUARDIAN_CHROME_HELPER_NICE === undefined
    ? 20
    : Number.parseInt(process.env.AGLIT_VM_GUARDIAN_CHROME_HELPER_NICE, 10);
const dryRun = process.env.AGLIT_VM_GUARDIAN_DRY_RUN === '1';
const once = process.env.AGLIT_VM_GUARDIAN_ONCE === '1' || process.argv.includes('--once');
const psMaxBufferMb = Math.max(
  1,
  Number.parseInt(process.env.AGLIT_VM_GUARDIAN_PS_MAX_BUFFER_MB || '16', 10)
);
const myPid = process.pid;
const myPgid = getOwnPgid();

function log(message) {
  console.log('[vm-resource-guardian] ' + message);
}

function run(command, args) {
  if (dryRun) {
    log('dry-run: ' + command + ' ' + args.join(' '));
    return false;
  }
  try {
    execFileSync(command, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function runSudo(command, args) {
  return run('sudo', ['-n', command, ...args]);
}

function reniceAbsolute(niceValue, pids) {
  if (pids.length === 0) return false;
  if (process.platform === 'darwin') {
    // macOS renice accepts multiple ids syntactically but has proven unreliable
    // for mixed inherited priorities. Apply each absolute priority separately so
    // a successful first id cannot mask unchanged siblings in the same batch.
    let changed = false;
    for (const pid of pids) {
      const args = [String(niceValue), '-p', String(pid)];
      changed = (runSudo('renice', args) || run('renice', args)) || changed;
    }
    return changed;
  }
  const args = ['-n', String(niceValue), '-p', ...pids.map(String)];
  return runSudo('renice', args) || run('renice', args);
}

function getOwnPgid() {
  try {
    return Number.parseInt(
      execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim(),
      10
    );
  } catch {
    return null;
  }
}

function listProcesses() {
  let output = '';
  try {
    output = execFileSync('ps', ['axo', 'pid=,pgid=,ni=,pcpu=,rss=,command='], {
      encoding: 'utf8',
      maxBuffer: psMaxBufferMb * 1024 * 1024,
    });
  } catch (error) {
    const code = error?.code ? String(error.code) : 'unknown';
    logCount('ps-failed:' + code, 'failed to list processes with ps (' + code + '); skipping tick');
    return [];
  }
  return output
    .split('\n')
    .map(line => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+([0-9.]+)\s+(\d+)\s+(.*)$/);
      if (!match) return null;
      return {
        pid: Number.parseInt(match[1], 10),
        pgid: Number.parseInt(match[2], 10),
        nice: Number.parseInt(match[3], 10),
        cpu: Number.parseFloat(match[4]),
        rssKb: Number.parseInt(match[5], 10),
        command: match[6] || '',
      };
    })
    .filter(Boolean);
}

function reportSiblingGuardians() {
  const siblingCount = listProcesses().filter(
    proc => proc.pid !== myPid && proc.command.includes('scripts/dev/vm-resource-guardian.js')
  ).length;
  if (siblingCount > 0) {
    log(
      'noticed ' +
        siblingCount +
        ' sibling guardian process' +
        (siblingCount === 1 ? '' : 'es') +
        '; leaving them untouched'
    );
  }
}

function isDeployTransport(proc) {
  const command = proc.command;
  return command.includes('/Applications/.aglit-deploys/');
}

function isManagedServingGeneration(proc) {
  return /\/Applications\/\.aglit-deploys\/generations\/[^/]+\/Aglit AI\.app\//.test(
    proc.command
  );
}

function isManagedDeployProcess(proc) {
  const command = proc.command;
  return (
    command.includes('with-heavy-deploy-lease.js --label desktop-managed') ||
    (command.includes('packages/desktop-app/scripts/deploy.js') &&
      command.includes('--managed-rollout')) ||
    (command.includes('node scripts/deploy.js') && command.includes('--managed-rollout'))
  );
}

function isCodexProcess(proc) {
  const command = proc.command;
  return (
    command.includes('/Applications/Codex.app/') ||
    command.includes('/Users/admin/.aglit-ai/codex-cli/') ||
    command.includes('/Users/admin/.codex/') ||
    command.includes('/Users/admin/.aglit-ai/bin/aglit-codex-signed-proxy') ||
    command.includes('/node_modules/@openai/codex/') ||
    command.includes('/node_modules/@openai/codex-darwin-') ||
    command.includes('/node_modules/@openai/codex-linux-') ||
    command.includes('/node_modules/@openai/codex-win32-') ||
    command.includes('mcp-stdio-server.js --employee-id') ||
    /(?:^|\s)codex(?:\s|$)/.test(command)
  );
}

function protectedTier(proc) {
  const command = proc.command;
  const isManagedGeneration = isManagedServingGeneration(proc);
  // Deploy transport is allowed to keep running, but it must not compete with
  // the desktop/stream runtime at protected priority just because its command
  // line mentions an Aglit app destination path.
  if (isDeployTransport(proc) && !isManagedGeneration) {
    return null;
  }

  if (
    command.includes('screen-capture-helper') ||
    command.includes('tart-guest-agent') ||
    command.includes('ChromeRemoteDesktopHost') ||
    command.includes('remoting_me2me_host') ||
    /\/System\/Library\/PrivateFrameworks\/SkyLight\.framework\/Resources\/WindowServer/.test(
      command
    ) ||
    /\/usr\/libexec\/replayd/.test(command)
  ) {
    return 'stream';
  }

  if (!command.includes('/Applications/Aglit AI.app/') && !isManagedGeneration) {
    return null;
  }

  // Electron renderer/GPU helpers can legitimately spike during app startup or
  // workspace hydration. Keep them normal priority so a hot renderer cannot
  // starve WindowServer, Chrome Remote Desktop, or the capture/control path.
  if (/Aglit AI Helper \(Renderer\)|Aglit AI Helper \(GPU\)/.test(command)) {
    return 'app-worker';
  }

  return 'app-control';
}

function isProtected(proc) {
  return protectedTier(proc) !== null;
}

function isChromeHelper(proc) {
  return /\/Applications\/Google Chrome\.app\/.*Google Chrome Helper/.test(proc.command);
}

function isBackgroundTooling(proc) {
  const command = proc.command;
  if (proc.pid === myPid || proc.pgid === myPgid) return false;
  if (isCodexProcess(proc)) return false;
  if (isProtected(proc)) return false;
  if (isDeployTransport(proc)) return true;
  return /chrome-headless-shell|ms-playwright|\/Simulator\.app|CoreSimulator|simctl|xcodebuild|XCBBuildService|SWBBuildService|ibtool|ibtoold|AssetCatalogSimulatorAgent|actool|swift-frontend|\bclang(?:\+\+)?\b|\bld\b|codesign|\bjest\b/.test(
    command
  );
}

function isDirectFormatterOrTest(proc) {
  const command = proc.command;
  if (proc.pid === myPid || proc.pgid === myPgid) return false;
  if (isCodexProcess(proc)) return false;
  if (isProtected(proc) || isDeployTransport(proc)) return false;
  if (
    !command.includes(projectRoot) &&
    !command.includes('/Users/admin/Projects/aglit-ai/') &&
    !command.includes('@aglit-ai/')
  ) {
    return false;
  }
  return /(?:^|\s)(?:node\s+)?(?:\.\/)?node_modules\/\.bin\/(?:jest|prettier)\b|\b(?:jest|prettier)\b/.test(
    command
  );
}

function isHeavyRepoWork(proc) {
  const command = proc.command;
  if (proc.pid === myPid || proc.pgid === myPgid) return false;
  if (isCodexProcess(proc)) return false;
  if (isProtected(proc)) return false;
  const hasRepoContext =
    command.includes(projectRoot) ||
    command.includes('/Users/admin/Projects/aglit-ai/') ||
    command.includes('@aglit-ai/');
  // Terminal commands launched by the packaged app often contain only a relative
  // executable and arguments (for example `node ./node_modules/.bin/tsc ...`).
  // They also inherit the app control process's negative nice value. Recognize
  // unambiguously heavy commands without relying on an absolute cwd being present
  // in `ps`, otherwise type checks and large Git operations can preempt chat and
  // stream work during concurrent task runs.
  const isExplicitHeavyCommand =
    /(?:^|\s)(?:node\s+)?(?:\.\/)?node_modules\/\.bin\/(?:tsc|vite|esbuild|rollup|jest)\b/.test(
      command
    ) ||
    /(?:^|[\/\s])(?:pnpm|npm|npx)\s+(?:exec\s+)?(?:tsc|vite|esbuild|rollup|jest)\b/.test(
      command
    ) ||
    /(?:^|[\/\s])git(?:\s+-[^\s]+)*\s+(?:reset|worktree|clone|checkout)\b/.test(command);
  if (!hasRepoContext && !isExplicitHeavyCommand) {
    return false;
  }
  if (command.includes('scripts/dev/vm-resource-guardian.js')) return false;
  return /(node|pnpm|npm|vite|tsc|esbuild|wrangler|workerd|expo|xcodebuild|jest|rollup|electron-builder)/.test(
    command
  );
}

function reniceProcesses(processes, niceValue, label) {
  if (!Number.isFinite(niceValue)) return;
  const pids = [
    ...new Set(
      processes
        .filter(proc => proc.nice !== niceValue)
        .map(proc => proc.pid)
        .filter(Boolean)
    ),
  ];
  if (pids.length === 0) return;
  reniceAbsolute(niceValue, pids);
  logCount(label + ':' + niceValue, 'set nice ' + niceValue + ' for ' + pids.length + ' ' + label);
}

function setNiceForProcesses(processes, niceValue, label) {
  if (!Number.isFinite(niceValue)) return;
  const pids = [
    ...new Set(
      processes
        .filter(proc => proc.nice !== niceValue)
        .map(proc => proc.pid)
        .filter(Boolean)
    ),
  ];
  if (pids.length === 0) return;
  reniceAbsolute(niceValue, pids);
  logCount(label + ':' + niceValue, 'set nice ' + niceValue + ' for ' + pids.length + ' ' + label);
}

function protectProcesses(processes) {
  const byTier = new Map();
  for (const proc of processes) {
    const tier = protectedTier(proc);
    if (!tier) continue;
    const tierProcesses = byTier.get(tier) || [];
    tierProcesses.push(proc);
    byTier.set(tier, tierProcesses);
  }

  setNiceForProcesses(byTier.get('stream') || [], streamNice, 'stream/control processes');
  setNiceForProcesses(byTier.get('app-control') || [], appControlNice, 'app control processes');
  setNiceForProcesses(byTier.get('app-worker') || [], appWorkerNice, 'app renderer/GPU processes');

  const protectedCount = [...byTier.values()].reduce((count, tierProcesses) => {
    return count + tierProcesses.length;
  }, 0);
  if (protectedCount > 0) {
    logCount('protected', 'protected ' + protectedCount + ' desktop/app/stream processes');
  }
}

const lastCountLogs = new Map();
function logCount(key, message) {
  const now = Date.now();
  const previous = lastCountLogs.get(key);
  if (previous?.message === message && now - previous.at < 60_000) return;
  lastCountLogs.set(key, { message, at: now });
  log(message);
}

function pressureSnapshot() {
  const cpuCount = Math.max(1, os.cpus().length);
  return { loadRatio: os.loadavg()[0] / cpuCount, freeMemMb: os.freemem() / 1024 / 1024 };
}

function tick() {
  const processes = listProcesses();
  const protectedProcesses = processes.filter(isProtected);
  protectProcesses(protectedProcesses);
  const heavyProcesses = processes.filter(isHeavyRepoWork);

  // Shells spawned by the desktop inherit the app-control nice value. Heavy child
  // commands are not control-plane work, so never let them retain a negative nice
  // value even before the machine crosses the pressure threshold.
  setNiceForProcesses(
    heavyProcesses.filter(proc => proc.nice < 0),
    0,
    'inherited-priority heavy repo processes'
  );

  const pressure = pressureSnapshot();
  const isHigh = pressure.loadRatio >= loadRatioThreshold || pressure.freeMemMb < minFreeMemMb;
  if (isHigh) {
    const managedDeployPgids = new Set(
      processes.filter(isManagedDeployProcess).map(proc => proc.pgid)
    );
    const managedDeployProcesses = processes.filter(proc => managedDeployPgids.has(proc.pgid));
    const pressureHeavyProcesses = heavyProcesses.filter(
      proc => !managedDeployPgids.has(proc.pgid)
    );
    const chromeHelpers = Number.isFinite(chromeHelperNice) ? processes.filter(isChromeHelper) : [];
    const backgroundTooling = processes.filter(isBackgroundTooling);
    const directFormatterOrTests = processes.filter(isDirectFormatterOrTest);
    reniceProcesses(pressureHeavyProcesses, heavyNice, 'heavy repo processes');
    reniceProcesses(backgroundTooling, heavyNice, 'background tooling processes');
    reniceProcesses(directFormatterOrTests, heavyNice, 'direct formatter/test processes');
    reniceProcesses(chromeHelpers, chromeHelperNice, 'Chrome helper processes');
    // Managed serving generations are protected above. Keep actual deploy
    // descendants at +20 so build tools cannot outrank task, API, or stream work.
    setNiceForProcesses(managedDeployProcesses, managedDeployNice, 'managed deploy processes');

    logCount(
      'pressure',
      'pressure load=' +
        pressure.loadRatio.toFixed(2) +
        'x freeMem=' +
        Math.round(pressure.freeMemMb) +
        'MB; priority shaping only'
    );
  }
}

log(
  'starting for ' +
    projectRoot +
    ' interval=' +
    intervalMs +
    'ms throttle=priority-only'
);
reportSiblingGuardians();
tick();
if (!once) setInterval(tick, intervalMs);
