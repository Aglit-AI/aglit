import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** A copied plugin catalog is not an installed native MCP runtime. Never repair
 * these paths by guessing an app, searching PATH, or changing the vendor config. */
export function assertNativeComputerRuntimeAssets(source: string): void {
  const unavailable = (missing: string[]): never => {
    throw Object.assign(new Error(
      `Native Computer Use runtime is unavailable on this computer: missing ${missing.join(', ')}. ` +
      'Install or repair the qualified native runtime on this original computer; a copied plugin catalog does not include its executable assets.'
    ), { code: 'native_computer_runtime_assets_unavailable', missingAssets: missing });
  };
  let server: { enabled?: boolean; command?: unknown; args?: unknown; env?: Record<string, unknown> };
  try {
    const catalog = path.join(source, '.tmp/bundled-marketplaces/openai-bundled');
    const manifest = JSON.parse(fs.readFileSync(path.join(catalog,
      'plugins/unified-computer-use/.codex-plugin/plugin.json'), 'utf8'));
    if (manifest.name !== 'unified-computer-use' || !/^\d+(?:\.\d+){2}$/.test(manifest.version) ||
        manifest.mcpServers !== './.mcp.json') return unavailable(['supported native plugin manifest']);
    const config = JSON.parse(fs.readFileSync(path.join(source,
      'plugins/cache/openai-bundled/unified-computer-use', manifest.version, '.mcp.json'), 'utf8'));
    server = config.mcpServers?.cua_repl;
    if (!server || server.enabled !== true) return unavailable(['enabled native MCP configuration']);
  } catch (error) {
    if ((error as { code?: string }).code === 'native_computer_runtime_assets_unavailable') throw error;
    return unavailable(['native plugin metadata']);
  }
  const file = (value: unknown, executable = false): boolean => {
    if (typeof value !== 'string') return false;
    try {
      const name = value.startsWith('file:') ? fileURLToPath(value) : value;
      if (!path.isAbsolute(name) || !fs.statSync(name).isFile()) return false;
      fs.accessSync(name, executable ? fs.constants.X_OK : fs.constants.R_OK);
      return true;
    } catch { return false; }
  };
  const missing: string[] = [];
  if (!file(server.command, true)) missing.push('MCP executable');
  const args = Array.isArray(server.args) ? server.args : [];
  if (!file(args.at(-1))) missing.push('REPL entry point');
  const roots = typeof server.env?.NODE_REPL_NODE_MODULE_DIRS === 'string'
    ? server.env.NODE_REPL_NODE_MODULE_DIRS.split(path.delimiter).filter(Boolean) : [];
  if (!roots.length || !roots.every(root => path.isAbsolute(root) &&
      file(path.join(root, '@oai/sky/package.json')))) missing.push('native service modules');
  if (missing.length) unavailable(missing);
}
