import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { createRequire } from 'module';

// Allow only reviewed launchers and the corresponding native layouts.
const LAUNCHER_SHA256: Record<string, string> = {
  '0.153.4': '61b0194f3bb6534439c8d26a3ed57d0805f84b884588b761795323eeb92fcf70',
  '0.159.2': '61b0194f3bb6534439c8d26a3ed57d0805f84b884588b761795323eeb92fcf70',
  '0.177.3': 'f9b71b1aa583ce0044f5b064997068db96696706e1922eff0dd071e25d9e6004',
  '0.166.0': 'e14fc83739c13c1074b12bd1acce4010c893c7f6fbfc1593b4a31d74cabb57af',
};
const targets: Record<string, [string, string]> = {
  'win32:x64': ['x86_64-pc-windows-msvc','@openai/codex-win32-x64'],
  'win32:arm64': ['aarch64-pc-windows-msvc','@openai/codex-win32-arm64'],
  'darwin:x64': ['x86_64-apple-darwin','@openai/codex-darwin-x64'],
  'darwin:arm64': ['aarch64-apple-darwin','@openai/codex-darwin-arm64'],
  'linux:x64': ['x86_64-unknown-linux-musl','@openai/codex-linux-x64'],
  'linux:arm64': ['aarch64-unknown-linux-musl','@openai/codex-linux-arm64'],
};
function small(file: string): Buffer {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 64 * 1024) throw new Error('Unsupported native launcher metadata');
  return fs.readFileSync(file);
}
function managedBy(root: string, entry: string, env: NodeJS.ProcessEnv): string {
  for (const start of new Set([root, path.dirname(path.resolve(entry))])) {
    let current = start;
    for (let depth = 0; depth < 64; depth++) {
      // Mirror only the positively understood upstream package ownership checks.
      if (path.basename(current) === 'packages') {
        try {
          const metadata = JSON.parse(small(path.join(current,'@openai','codex.json')).toString());
          if (metadata.name === '@openai/codex') {
            const id = metadata.installId || '';
            if (typeof id !== 'string') throw new Error('Invalid package install identity');
            const install = id.startsWith('#') ? path.join(current,'@openai/codex'+id)
              : path.join(current,'@openai/codex',id);
            for (const relative of ['lib/node_modules','node_modules']) {
              try { if (fs.realpathSync(path.join(install,relative,'@openai/codex')) === root) return 'CODEX_MANAGED_BY_VITE_PLUS'; } catch {}
            }
          }
        } catch {}
      }
      const modules = path.join(current,'node_modules');
      try {
        if (fs.existsSync(path.join(modules,'.modules.yaml')) &&
            fs.realpathSync(path.join(modules,'@openai/codex')) === root) return 'CODEX_MANAGED_BY_PNPM';
      } catch {}
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
      if (depth === 63) throw new Error('Unsupported native launcher ancestor depth');
    }
  }
  if (/\bbun\//.test(env.npm_config_user_agent || '') || (env.npm_execpath || '').includes('bun') ||
      path.dirname(entry).includes('.bun/install/global') || path.dirname(entry).includes('.bun\\install\\global')) return 'CODEX_MANAGED_BY_BUN';
  return 'CODEX_MANAGED_BY_NPM';
}
export function describeCodexSpawnError(error: Error, command: string, cwd: string): Error {
  if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'ENOENT') return error;
  try {
    if (fs.statSync(command).isFile()) {
      return Object.assign(new Error(
        `Windows could not start Codex in the working directory "${cwd}". Check that the folder or mapped drive is available.`
      ), { code: 'ENOENT', cause: error });
    }
  } catch {
    // Preserve the original executable error when the binary itself is unavailable.
  }
  return error;
}

export function resolveCodexNativeCommand(command: string, args: string[], env: NodeJS.ProcessEnv):
  { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  const unchanged = { command, args, env };
  try {
    if (!path.isAbsolute(command) || !/^(node|node.exe)$/.test(path.basename(command).toLowerCase()) ||
        !args[0] || !path.isAbsolute(args[0])) return unchanged;
    const entry = fs.realpathSync(args[0]);
    if (path.basename(entry) !== 'codex.js' || path.basename(path.dirname(entry)) !== 'bin') return unchanged;
    const root = fs.realpathSync(path.join(path.dirname(entry),'..'));
    const metadata = JSON.parse(small(path.join(root,'package.json')).toString());
    const reviewedVersion = metadata.version === '0.153.4' ||
      (['0.159.2', '0.166.0', '0.177.3'].includes(metadata.version) && (
        (process.platform === 'darwin' && process.arch === 'arm64') ||
        (process.platform === 'win32' && process.arch === 'x64')
      ));
    if (metadata.name !== '@openai/codex' || !reviewedVersion ||
        metadata.bin?.codex !== 'bin/codex.js' ||
        createHash('sha256').update(small(entry)).digest('hex') !== LAUNCHER_SHA256[metadata.version]) return unchanged;
    const target = targets[process.platform+':'+process.arch];
    if (!target) return unchanged;
    const [triple, platformPackage] = target;
    let vendor = path.join(root,'vendor');
    try {
      const packageJson = createRequire(entry).resolve(platformPackage+'/package.json');
      const platformMetadata = JSON.parse(small(packageJson).toString());
      if (platformMetadata.name !== '@openai/codex' ||
          platformMetadata.version !== metadata.version+'-'+process.platform+'-'+process.arch) return unchanged;
      vendor = path.join(path.dirname(packageJson),'vendor');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') return unchanged;
    }
    let native = fs.realpathSync(path.join(vendor,triple,'bin',process.platform === 'win32' ? 'codex.exe' : 'codex'));
    // Electron fs can report an ASAR member as a file, but OS spawn cannot execute it.
    // Only use that archive's corresponding unpacked payload; never another binary.
    const nativeParts = native.split(path.sep);
    const archiveParts = nativeParts.filter(part => part.endsWith('.asar'));
    if (archiveParts.length > 1) return unchanged;
    if (archiveParts.length === 1) {
      native = fs.realpathSync(nativeParts.map(part =>
        part.endsWith('.asar') ? part + '.unpacked' : part
      ).join(path.sep));
    }
    if (native.split(path.sep).some(part => part.endsWith('.asar')) ||
        !fs.statSync(native).isFile()) return unchanged;
    const nativeEnv: NodeJS.ProcessEnv = { ...env, CODEX_MANAGED_PACKAGE_ROOT: root };
    for (const name of ['CODEX_MANAGED_BY_NPM','CODEX_MANAGED_BY_PNPM','CODEX_MANAGED_BY_BUN','CODEX_MANAGED_BY_VITE_PLUS']) delete nativeEnv[name];
    nativeEnv[managedBy(root,args[0],env)] = '1';
    // Mirror 0.177.3's child-process handoff. Pane credentials are execve-only.
    if (metadata.version === '0.177.3') {
      delete nativeEnv.OSC7577_TOKEN;
      delete nativeEnv.PROGRAM_RESUME_TOKEN;
    }
    // Authenticated proxy env, original arguments, config and stdio are preserved.
    return { command: native, args: args.slice(1), env: nativeEnv };
  } catch { return unchanged; }
}
