#!/usr/bin/env node
'use strict';
// DNS challenges are public validation values. Account/certificate private keys
// stay in a private development-only state directory and never enter the repo.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createRequire} = require('node:module');
async function issue(toolingRoot, environment = 'legacy') {
  const domain = {legacy: 'aglit.app', dev: 'dev.aglit.ai', staging: 'staging.aglit.ai', private: 'aglit.ai'}[environment];
  if (!domain) throw Error('Expected legacy, dev, staging or private certificate environment');
  const manifest = JSON.parse(fs.readFileSync(path.join(toolingRoot, 'node_modules/acme-client/package.json'), 'utf8'));
  if (manifest.name !== 'acme-client' || manifest.version !== '5.4.0') throw Error('Pinned ACME client required');
  const acme = createRequire(path.join(toolingRoot, 'package.json'))('acme-client');
  const access = path.join(os.homedir(), '.aglit-ai/development/private-dev-access');
  const state = environment === 'legacy' ? access : path.join(access, environment);
  fs.mkdirSync(state, {recursive: true, mode: 0o700});
  if (fs.realpathSync(state) !== state) throw Error('Canonical private development state required');
  fs.chmodSync(state, 0o700);
  const account = path.join(access, 'acme-account.key');
  if (environment === 'private' && !fs.existsSync(account)) throw Error('Existing ACME account required for private environment certificate');
  if (fs.existsSync(account)) {
    const original = fs.lstatSync(account);
    if (!original.isFile() || original.isSymbolicLink() || original.uid !== process.getuid() || original.mode & 0o077) throw Error('Original private ACME account required');
  }
  if (!fs.existsSync(account)) fs.writeFileSync(account, await acme.crypto.createPrivateKey(), {flag: 'wx', mode: 0o600});
  // The private option publishes only the existing apex and wildcard to CT,
  // never the environment labels. A wildcard covers one DNS label only.
  const [key, csr] = await acme.crypto.createCsr({commonName: domain, altNames: [domain, `*.${domain}`]});
  const client = new acme.Client({directoryUrl: acme.directory.letsencrypt.production, accountKey: fs.readFileSync(account)});
  const pending = [];
  const cert = await client.auto({csr, email: 'allen@aglit.ai', termsOfServiceAgreed: true, challengePriority: ['dns-01'],
    challengeCreateFn: async (authz, challenge, value) => {
      if (challenge.type !== 'dns-01' || authz.identifier.value !== domain) throw Error('Only development-domain DNS validation is allowed');
      const item = {name: `_acme-challenge.${domain}`, type: 'TXT', value}; pending.push(item);
      fs.writeFileSync(path.join(state, 'pending-dns.json'), JSON.stringify(pending, null, 2), {mode: 0o600});
      const deadline = Date.now() + 20 * 60000;
      while (Date.now() < deadline) {
        const response = await fetch(`https://cloudflare-dns.com/dns-query?name=_acme-challenge.${domain}&type=TXT`, {headers: {accept: 'application/dns-json'}, signal: AbortSignal.timeout(10000)});
        const dns = await response.json();
        if (dns.Answer?.some(row => row.type === 16 && row.data.replaceAll('"', '') === value)) return;
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
      throw Error('Development DNS challenge was not published in time');
    },
    challengeRemoveFn: async () => {},
  });
  fs.writeFileSync(path.join(state, `${domain}.key`), key, {mode: 0o600});
  fs.writeFileSync(path.join(state, `${domain}.crt`), cert, {mode: 0o600});
  return {state, issued: true, domains: [domain, `*.${domain}`]};
}
if (require.main === module) issue(path.resolve(process.argv[2]), process.argv[3]).then(value => console.log(JSON.stringify(value))).catch(error => {console.error(error.message);process.exitCode = 1;});
