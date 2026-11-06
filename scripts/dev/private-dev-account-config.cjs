'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
// Only the original operator's private registrations supply the new Dev alias.
function loadPrivateDevAccountConfig({publicOnly = false, optional = false} = {}) {
  const root = path.join(os.homedir(), '.aglit-ai/development/environment-auth');
  if (optional && (!fs.existsSync(root) || ['dev-login-web', 'dev-login-ios', 'dev-tools-web', 'dev-tools-ios'].every(name => !fs.existsSync(path.join(root, name + '.json'))))) return null;
  const check = file => {
    const stat = fs.lstatSync(file);
    if (process.platform !== 'darwin' || fs.realpathSync(file) !== file || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.isSymbolicLink()) throw Error('Private Dev registrations required');
    return stat;
  };
  if (!check(root).isDirectory()) throw Error('Private Dev registration directory required');
  const read = name => {
    const file = path.join(root, name + '.json'), stat = check(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384) throw Error('Private Dev registration file required');
    let value;
    try {value = JSON.parse(fs.readFileSync(file, 'utf8'));} catch {throw Error('Invalid private Dev registration');}
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        typeof value.clientId !== 'string' || !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(value.clientId)) throw Error('Registered Dev Google client required');
    return value;
  };
  const loginWeb = read('dev-login-web'), loginIos = read('dev-login-ios');
  const toolsWeb = read('dev-tools-web'), toolsIos = read('dev-tools-ios');
  for (const value of [loginWeb, toolsWeb]) if (value.origin !== 'https://dev.aglit.ai' || value.redirectUri !== 'https://dev.aglit.ai/oauth/callback') throw Error('Exact Dev browser registration required');
  for (const value of [loginIos, toolsIos]) if (value.bundleId !== 'ai.aglit.mobile.dev' || !/^[A-Z0-9]{10}$/.test(value.teamId)) throw Error('Exact Dev native registration required');
  if (new Set([loginWeb, loginIos, toolsWeb, toolsIos].map(value => value.clientId)).size !== 4) throw Error('Separate Dev Google clients required');
  const config = {
    GOOGLE_LOGIN_CLIENT_ID: loginWeb.clientId, GOOGLE_LOGIN_IOS_CLIENT_ID: loginIos.clientId,
    GOOGLE_CLIENT_ID: toolsWeb.clientId, GOOGLE_IOS_CLIENT_ID: toolsIos.clientId,
  };
  if (!publicOnly) {
    for (const value of [loginWeb, toolsWeb]) if (typeof value.clientSecret !== 'string' || !value.clientSecret || value.clientSecret.length > 512) throw Error('Private Dev Google client secret required');
    Object.assign(config, {GOOGLE_LOGIN_CLIENT_SECRET: loginWeb.clientSecret, GOOGLE_CLIENT_SECRET: toolsWeb.clientSecret});
  }
  return config;
}
module.exports = {loadPrivateDevAccountConfig};
