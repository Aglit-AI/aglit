import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import type { Plugin } from 'vite';

const prefix = 'virtual:aglit-console-locale/';
const sourceDirectory = fileURLToPath(new URL('../types/src/i18n', import.meta.url));
const sourceEntry = path.join(sourceDirectory, 'translations/index.ts');

type Translation = Record<string, unknown>;

export function consoleLocales(): Plugin {
  let compiled: Promise<{
    resources: Record<string, { translation: Translation }>;
    inputs: string[];
  }> | undefined;

  const isLocaleSource = (file: string) => file.startsWith(sourceDirectory + path.sep);
  const compile = async () => {
    const output = await build({
      absWorkingDir: sourceDirectory,
      entryPoints: [sourceEntry],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      metafile: true,
      write: false,
    });
    const module = { exports: {} as { translations: Record<string, { translation: Translation }> } };
    runInNewContext(output.outputFiles[0].text, { module }, { filename: sourceEntry });
    return {
      resources: module.exports.translations,
      inputs: Object.keys(output.metafile.inputs).map(file => path.resolve(sourceDirectory, file)),
    };
  };

  return {
    name: 'aglit-console-locales',
    resolveId(id) {
      if (id.startsWith(prefix)) return '\0' + id;
    },
    async load(id) {
      if (!id.startsWith('\0' + prefix)) return;
      const result = await (compiled ??= compile());
      for (const file of result.inputs) this.addWatchFile(file);
      const locale = id.slice(prefix.length + 1);
      if (locale === 'loaders') {
        const loaders = Object.keys(result.resources)
          .filter(language => language !== 'en' && !language.includes('-'))
          .map(language => `${JSON.stringify(language)}: () => import(${JSON.stringify(prefix + language)})`);
        return `export default {${loaders.join(',')}};`;
      }
      const resource = Object.hasOwn(result.resources, locale) && result.resources[locale];
      if (!resource) throw new Error(`Unknown Console locale: ${locale}`);
      return `export default ${JSON.stringify(resource.translation)};`;
    },
    watchChange(file) {
      if (isLocaleSource(file)) compiled = undefined;
    },
    handleHotUpdate({ file, server }) {
      if (!isLocaleSource(file)) return;
      compiled = undefined;
      const graph = server.moduleGraph;
      for (const [id, module] of graph.idToModuleMap) {
        if (id.startsWith('\0' + prefix)) graph.invalidateModule(module);
      }
      server.ws.send({ type: 'full-reload' });
      return [];
    },
  };
}
