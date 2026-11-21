'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {setTimeout:delay} = require('node:timers/promises');
const label = 'ai.aglit.staging.api';
const revisionPath = '/__aglit_staging_revision';

function privateBytes(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || stat.mode & 0o077 ||
      stat.size > 131072 || fs.realpathSync(file) !== file) throw Error('Original private Staging launch agent required');
  return fs.readFileSync(file);
}

function portIsOpen(port) {
  return new Promise((resolve,reject) => {
    const socket = net.connect({host:'127.0.0.1',port});
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', error => {
      if (error.code === 'ECONNREFUSED') resolve(false);
      else reject(error);
    });
    socket.setTimeout(1000, () => {socket.destroy(); reject(Error('Staging API port state unknown'));});
  });
}

function originalMiniflare({state, binding}) {
  if (process.platform !== 'darwin' || state !== path.join(os.homedir(),'.aglit-ai/staging') ||
      fs.realpathSync(state) !== state) throw Error('Exact original Staging storage host required');
  const domain = `gui/${process.getuid()}`;
  const target = `${domain}/${label}`;
  const plist = path.join(os.homedir(),'Library/LaunchAgents',`${label}.plist`);
  const bytes = privateBytes(plist);
  const plistHash = createHash('sha256').update(bytes).digest('hex');
  const currentLink = path.join(state,'current');
  const current = fs.realpathSync(currentLink);
  const slot = path.basename(current);
  if (!['a','b'].includes(slot) || path.dirname(current) !== path.join(state,'releases') ||
      !fs.lstatSync(currentLink).isSymbolicLink()) throw Error('Original Staging slot required');
  const plistJson = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert','json','-o','-',plist],
    {encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:5000}));
  const args = plistJson.ProgramArguments;
  if (plistJson.Label !== label || !Array.isArray(args) || args.length !== 3 ||
      args[0] !== process.execPath || args[1] !== path.join(currentLink,'runtime.cjs') || args[2] !== currentLink) {
    throw Error('Original Staging API service binding differs');
  }
  const receipt = JSON.parse(privateBytes(path.join(state,`server-install-${slot}`,'installation.json')));
  if (receipt.sourceSha !== binding.previousSourceSha || receipt.artifactSha256 !== binding.previousArtifactSha256 ||
      receipt.serverRuntime !== 'miniflare') throw Error('Original Miniflare release binding differs');
  function loaded() {
    try {launch(['print',target]); return true;}
    catch (error) { if(error.status === 113) return false; throw error; }
  }
  function launch(args) {
    return execFileSync('/bin/launchctl',args,{stdio:['ignore','pipe','ignore'],timeout:25000});
  }
  function assertOriginal() {
    if (fs.realpathSync(currentLink) !== current || !privateBytes(plist).equals(bytes)) {
      throw Error('Original Miniflare launch configuration changed');
    }
  }
  async function matchesRevision(url) {
    const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(3000)});
    if (!response.ok) { await response.body?.cancel(); return false; }
    const v = await response.json();
    return v.sourceSha === receipt.sourceSha && v.artifactSha256 === receipt.artifactSha256 && v.serverRuntime === 'miniflare';
  }
  async function stopped() {
    return !loaded() && !(await portIsOpen(58987)) && !(await portIsOpen(58988));
  }
  const loopback = 'http://127.0.0.1:58987'+revisionPath;
  return {
    snapshotInput:{state,current,slot,plist,plistHash,receipt},
    async preflight() {
      assertOriginal();
      if (!loaded() || !(await matchesRevision(loopback))) throw Error('Original Miniflare API readiness required');
    },
    async stop(assertBound) {
      await assertBound();
      assertOriginal();
      if (!loaded()) throw Error('Original Miniflare API stopped unexpectedly');
      launch(['bootout',target]);
      const deadline = Date.now()+30000;
      while (!(await stopped())) {
        if (Date.now() >= deadline) throw Error('Original Miniflare writer stop not confirmed');
        await delay(250);
      }
    },
    async assertStopped() {
      assertOriginal();
      if (!(await stopped())) throw Error('Original Miniflare writer remains active');
    },
    // The caller restores the exact slot and plist before calling resume. This
    // startup cannot accidentally load the candidate or a new configuration.
    async resume(assertBound) {
      await assertBound();
      assertOriginal();
      if (!loaded()) launch(['bootstrap',domain,plist]);
      const deadline = Date.now()+90000;
      do {
        assertOriginal();
        let ready = false;
        try {ready = await matchesRevision(loopback);} catch {}
        if (ready) return;
        await delay(500);
      } while (Date.now() < deadline);
      throw Error('Original Miniflare API recovery not verified');
    },
  };
}

module.exports = {originalMiniflare};
