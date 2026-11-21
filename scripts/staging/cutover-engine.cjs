'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const label = 'ai.aglit.staging.open-orange-engine';
const xml = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

// The deployment owner passes paths resolved on the original storage host. The
// token is provisioned by the CLI engine and stays in its private depot.
function prepareCutoverEngine({state, artifact, endpoint, engineBinary, tailscaleBinary, assertBound, recovery=false}) {
  if (state !== path.join(os.homedir(),'.aglit-ai/staging') || fs.realpathSync(state) !== state ||
      process.platform !== 'darwin' || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw Error('Original verified Staging storage host required');
  }
  if (!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(new URL(endpoint).hostname) ||
      new URL(endpoint).origin !== endpoint || !endpoint.startsWith('https://') || !new URL(endpoint).port) {
    throw Error('Original private TLS storage route required');
  }
  const launcherFiles = ['server-engine-supervisor.cjs','server-engine.cjs','server-engine-tls.cjs','server-profile-file.cjs'];
  for (const file of [engineBinary,tailscaleBinary,...launcherFiles.map(name => path.join(artifact,name))]) {
    if (!path.isAbsolute(file) || fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) {
      throw Error('Original managed engine executables required');
    }
  }
  const domain = `gui/${process.getuid()}`;
  const target = `${domain}/${label}`;
  const configuration = path.join(state,'open-orange.json');
  const plist = path.join(os.homedir(),'Library/LaunchAgents',`${label}.plist`);
  const launch = args => execFileSync('/bin/launchctl',args,{stdio:['ignore','pipe','ignore'],timeout:25000});
  function loaded() {
    try { launch(['print',target]); return true; }
    catch (error) { if (error.status === 113) return false; throw error; }
  }
  function absent(file) {
    try { fs.lstatSync(file); throw Error('Original Staging engine state already exists'); }
    catch(error) { if (error.code !== 'ENOENT') throw error; }
  }
  function exclusive(file, contents) {
    const fd = fs.openSync(file,'wx',0o600);
    try {fs.writeFileSync(fd,contents);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  }
  function readOwned(file, expected) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077 ||
        fs.realpathSync(file) !== file || stat.size !== Buffer.byteLength(expected) || fs.readFileSync(file,'utf8') !== expected) {
      throw Error('Cutover engine service ownership changed');
    }
  }
  if (!recovery) {
    absent(plist);
    absent(configuration);
    if (loaded()) throw Error('A Staging engine service is already loaded');
  }
  let plistContents, configContents, ownedPlist=false, ownedConfig=false, depot;
  async function start(imported) {
    await assertBound();
    depot = imported?.depot;
    const root = path.join(state,'migration-efto127');
    if (typeof depot !== 'string' || path.dirname(path.dirname(depot)) !== root || path.basename(depot) !== 'depot' ||
        fs.realpathSync(depot) !== depot || imported.result?.purpose !== 'frozen-staging-import') {
      throw Error('Exact final imported engine depot required');
    }
    for (const directory of [depot,path.join(depot,'log'),path.join(depot,'objects')]) {
      const stat = fs.lstatSync(directory);
      if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077 || fs.realpathSync(directory) !== directory) {
        throw Error('Original private imported engine directory required');
      }
    }
    absent(path.join(depot,'engine.lock'));
    const tokenFile = path.join(depot,'engine.token');
    absent(tokenFile);
    // The engine outlives either API release slot. Keep its audited launcher
    // in the adopted store so a later blue/green deploy cannot remove it.
    const launcher=path.join(depot,'launcher');
    fs.mkdirSync(launcher,{mode:0o700});
    for (const name of launcherFiles) exclusive(path.join(launcher,name),fs.readFileSync(path.join(artifact,name)));
    const savedBinary=path.join(launcher,'engine');
    fs.copyFileSync(engineBinary,savedBinary,fs.constants.COPYFILE_EXCL);
    fs.chmodSync(savedBinary,0o700);
    const binaryFd=fs.openSync(savedBinary,'r');
    try { fs.fsyncSync(binaryFd); } finally {fs.closeSync(binaryFd);}
    for (const directory of [launcher,depot]) {
      const fd=fs.openSync(directory,'r');
      try {fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
    }
    const args = [process.execPath,path.join(launcher,'server-engine-supervisor.cjs'),depot,savedBinary,endpoint,tailscaleBinary]
      .map(value => `<string>${xml(value)}</string>`).join('');
    plistContents = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args}</array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer><key>ExitTimeOut</key><integer>45</integer>
</dict></plist>`;
    configContents=JSON.stringify({version:1,endpoint,namespace:'default',tokenFile});
    exclusive(path.join(state,'candidate.lock','engine-ownership.json'),JSON.stringify({depot,plistContents,configContents}));
    exclusive(plist,plistContents); ownedPlist=true;
    execFileSync('/usr/bin/plutil',['-lint',plist],{stdio:'pipe',timeout:5000});
    launch(['bootstrap',domain,plist]);
    const deadline = Date.now()+60000;
    const {probeSharedEngine} = require('./open-orange.cjs');
    const {privateText} = require('./server-profile-file.cjs');
    do {
      let ready = false;
      try {
        const token = privateText(tokenFile).trim();
        if (/^[a-f0-9]{64}$/.test(token)) {
          await probeSharedEngine({RIVET_ENDPOINT:endpoint,RIVET_TOKEN:token,RIVET_NAMESPACE:'default'});
          ready=true;
        }
      } catch {}
      if (ready) {
        await assertBound();
        if (!loaded()) throw Error('Managed Staging engine lost service ownership');
        exclusive(configuration,configContents); ownedConfig=true;
        return;
      }
      await delay(500);
    } while (Date.now() < deadline);
    throw Error('Private OpenOrange engine readiness not confirmed');
  }
  async function undo() {
    await assertBound();
    if (ownedPlist) {
      readOwned(plist,plistContents);
      if (loaded()) launch(['bootout',target]);
      const deadline=Date.now()+45000;
      while (loaded() || fs.existsSync(path.join(depot,'engine.lock'))) {
        if (Date.now()>=deadline) throw Error('Private OpenOrange engine shutdown not confirmed');
        await delay(250);
      }
      fs.unlinkSync(plist);
      ownedPlist=false;
    }
    if (ownedConfig) {
      readOwned(configuration,configContents);
      fs.unlinkSync(configuration);
      ownedConfig=false;
    }
  }
  async function recoverUndo(expectedDepot) {
    await assertBound();
    const receipt=path.join(state,'candidate.lock','engine-ownership.json');
    if (!fs.existsSync(receipt)) {
      absent(configuration); absent(plist);
      if (loaded()) throw Error('Unbound engine service during cutover recovery');
      return;
    }
    const saved=require('./runtime.cjs').privateJson(receipt);
    if (saved.depot!==expectedDepot || typeof saved.plistContents!=='string' ||
        typeof saved.configContents!=='string') throw Error('Staging engine recovery binding changed');
    depot=saved.depot; plistContents=saved.plistContents; configContents=saved.configContents;
    ownedPlist=fs.existsSync(plist); ownedConfig=fs.existsSync(configuration);
    if(!ownedPlist && loaded()) throw Error('Unbound engine service during cutover recovery');
    await undo();
  }
  return {start,undo,recoverUndo};
}

module.exports = {prepareCutoverEngine};
