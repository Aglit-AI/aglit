'use strict';
// Compile the small administration library for Public API compatibility consumers.
// The app imports these same sources directly through its normal renderer compiler.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const ts = require('typescript');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-management-types-'));
(async () => {
  try {
    const parsed = ts.getParsedCommandLineOfConfigFile(path.join(root, 'tsconfig.management.json'), {
      declaration: true, emitDeclarationOnly: true, outDir: temporary,
    }, ts.sys);
    const program = ts.createProgram(parsed.fileNames, parsed.options);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    if (diagnostics.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: name => name, getCurrentDirectory: () => root, getNewLine: () => '\n',
    }));
    const names = ['teams/index', 'teams/browser', 'teams/styles', 'pipelines/index', 'pipelines/browser', 'pipelines/styles', 'pipelines/contracts'];
    // emitSkipped is also set when the program contains a JSON module (shared
    // appearance palette), which has no declaration output. Check the files.
    const result = program.emit();
    const missing = names.filter(name => !fs.existsSync(path.join(temporary, 'runtime-ui/src/management', name + '.d.ts')));
    if (result.diagnostics.length || missing.length) throw new Error('Management declarations were not emitted' + (missing.length ? ': ' + missing.join(', ') : '.'));
    const output = path.join(root, 'dist/management');
    await esbuild.build({
      entryPoints: names.map(name => path.join(root, 'src/management', name + '.ts')),
      outdir: output, outbase: path.join(root, 'src/management'), bundle: true,
      packages: 'external', platform: 'neutral', format: 'esm', target: 'es2022',
    });
    await esbuild.build({
      stdin: { contents: `export { compilePipelineConfig, parsePipelineConfig, pipelineStages } from ${JSON.stringify(path.join(root, '../pipeline-app/src/pipeline-config.cjs'))};`, resolveDir: root },
      outfile: path.join(output, 'pipeline-config.js'), bundle: true,
      platform: 'browser', format: 'esm', target: 'es2022',
    });
    fs.copyFileSync(path.join(root, '../pipeline-app/src/pipeline-config.d.cts'), path.join(output, 'pipeline-config.d.ts'));
    for (const name of names) fs.writeFileSync(
      path.join(output, name + '.d.ts'),
      fs.readFileSync(path.join(temporary, 'runtime-ui/src/management', name + '.d.ts'), 'utf8')
        .replaceAll('../../../../shared-ui/src/management/index', '../../../../shared-ui/dist/management/index.js')
    );
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
