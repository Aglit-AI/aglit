'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { privateText } = require('./server-profile-file.cjs');

const releaseRecipes = {
  staging: {
    provider: 'managed-release',
    ingress: 'private-tailscale',
    origin: 'https://staging.aglit.ai',
    setting: 'connectionFile',
    privateFile: ['.aglit-ai', 'staging', 'target.json'],
    command: 'deploy:staging:artifact',
    script: 'node ../../scripts/deploy/with-heavy-deploy-lease.js --label public-api-staging -- node ../../scripts/staging/deploy.cjs --prepared --shared-open-orange',
  },
  production: {
    provider: 'cloudflare',
    ingress: 'existing-https',
    origin: 'https://console.aglit.ai',
    setting: 'routingConfigFile',
    privateFile: ['.aglit-ai', 'deployment', 'public-api', 'routing.json'],
    command: 'deploy',
    script: 'pnpm run security-scan && node infra/scripts/deploy-hybrid.js',
  },
};
function isRepositoryOrigin(value, allowStagingAlias) {
  // Git supports both scp-style and URL-style SSH remotes.
  const scp = /^git@([^:/]+):(.+)$/.exec(value);
  const origin = new URL(scp ? 'ssh://git@' + scp[1] + '/' + scp[2] : value);
  const expectedPath = /^\/aglit-ai\/monorepo(?:\.git)?$/i.test(origin.pathname);
  if (!expectedPath || origin.password || origin.port || origin.search || origin.hash) return false;
  if (origin.hostname === 'github.com') {
    return origin.protocol === 'https:' && !origin.username ||
      origin.protocol === 'ssh:' && origin.username === 'git';
  }
  if (!allowStagingAlias || origin.protocol !== 'ssh:' || origin.username !== 'git' ||
      origin.hostname !== 'github-aglit-monorepo') return false;
  // The original Staging runner uses its own repository-specific SSH identity.
  const effective = execFileSync('/usr/bin/ssh', ['-G', 'git@github-aglit-monorepo'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
  });
  const settings = new Map(effective.split('\n').map(line => line.split(' ', 2)));
  return settings.get('hostname') === 'github.com' &&
    settings.get('user') === 'git' && settings.get('port') === '22';
}

function repoPackage(recipe) {
  try {
    const git = (...args) => execFileSync('git', args, {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    }).trim();
    const root = git('rev-parse', '--show-toplevel');
    if (!path.isAbsolute(root) || !isRepositoryOrigin(git('-C', root, 'config', '--local', '--get', 'remote.origin.url'), recipe.provider === 'managed-release')) {
      throw Error();
    }
    const directory = path.join(root, 'packages', 'public-api');
    const manifestFile = path.join(directory, 'package.json');
    if (fs.realpathSync(manifestFile) !== manifestFile) throw Error();
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    if (manifest.name !== '@aglit-ai/public-api' || manifest.scripts?.[recipe.command] !== recipe.script ||
        Object.hasOwn(manifest.scripts, 'pre' + recipe.command) ||
        Object.hasOwn(manifest.scripts, 'post' + recipe.command)) throw Error();
    return directory;
  } catch {
    throw Error('Run this managed deployment from the Aglit monorepo with its original Public API release recipe.');
  }
}

function runRecipe(directory, recipe, routingConfigFile) {
  return new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['run', recipe.command], {
      cwd: directory, stdio: 'inherit',
      env: routingConfigFile ? { ...process.env, AGLIT_PUBLIC_API_ROUTING_CONFIG: routingConfigFile } : process.env,
    });
    child.once('error', () => reject(Error('Could not start the existing Public API release recipe.')));
    // Exit 75 is the release recipe's capacity wait (for example low disk
    // headroom before heavy work): nothing ran, so the caller must wait and
    // retry rather than record a failure. Pass it through unchanged.
    child.once('close', code => code === 0 ? resolve() : code === 75 ?
      reject(Object.assign(Error('The existing Public API release recipe is waiting for capacity (exit 75); nothing was deployed. It retries when capacity returns.'), { exitCode: 75 })) :
      reject(Error('The existing Public API release recipe did not complete. Inspect its output and receipts.')));
  });
}

function prepareManagedRelease(name, env, config) {
  const recipe = Object.hasOwn(releaseRecipes, name) ? releaseRecipes[name] : undefined;
  const publicKeys = ['AGLIT_MANAGED_RELEASE', 'AGLIT_TARGET', 'AGLIT_INGRESS', 'AGLIT_APP_ORIGIN', 'AGLIT_DEPLOYMENT'];
  if (!recipe || env.AGLIT_MANAGED_RELEASE !== 'public-api' ||
      Object.keys(env).some(key => !publicKeys.includes(key)) ||
      config.deployment.provider !== recipe.provider || env.AGLIT_INGRESS !== recipe.ingress ||
      config.publicOrigin !== recipe.origin || Object.keys(config.deployment).length !== 2) {
    throw Error('The managed profile must identify the matching Public API environment and reference its existing operator file.');
  }
  const original = path.join(os.homedir(), ...recipe.privateFile);
  if (config.deployment[recipe.setting] !== original) {
    throw Error('The managed profile must reference the original private operator file for this environment.');
  }
  const directory = repoPackage(recipe);
  const operator = JSON.parse(privateText(original));
  const plan = { environment: name, provider: recipe.provider, ingress: recipe.ingress, origin: recipe.origin };
  if (name === 'staging') {
    if (operator?.version !== 1 || !['local', 'ssh', 'aglit-ssh'].includes(operator.mode)) {
      throw Error('The existing private staging connection is invalid.');
    }
    plan.connectionMode = operator.mode;
    plan.action = 'Deploy the prepared Staging application, or retain an identical audited healthy release without restarting';
  } else {
    if (operator?.version !== 1 || !operator.workers || typeof operator.workers !== 'object' ||
        Array.isArray(operator.workers) || process.env.AGLIT_PUBLIC_API_ROUTING_CONFIG &&
        process.env.AGLIT_PUBLIC_API_ROUTING_CONFIG !== original) {
      throw Error('The existing private Cloudflare routing selection is invalid or differs from the profile.');
    }
    plan.action = 'Run the existing four-Worker publisher with its normal approvals and receipts';
  }
  return { plan, deploy: () => runRecipe(directory, recipe, name === 'production' ? original : undefined) };
}

function prepareDefaultStagingRelease() {
  const recipe = releaseRecipes.staging;
  const connectionFile = path.join(os.homedir(), ...recipe.privateFile);
  return prepareManagedRelease('staging', {
    AGLIT_MANAGED_RELEASE: 'public-api', AGLIT_INGRESS: recipe.ingress,
  }, {
    publicOrigin: recipe.origin,
    deployment: { provider: recipe.provider, connectionFile },
  });
}

module.exports = { prepareManagedRelease, prepareDefaultStagingRelease };
