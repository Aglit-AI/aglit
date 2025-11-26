#!/usr/bin/env node
/**
 * Automatically removes unused locals/parameters/destructured properties by applying
 * TypeScript quick fixes for TS6133/TS6138/TS6192 diagnostics.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const targetDiagnosticCodes = new Set([6133, 6138, 6192]);

function parseArgs() {
  const args = process.argv.slice(2);
  let projectPath;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--project' || arg === '-p') {
      if (i + 1 >= args.length) {
        throw new Error('Missing value after --project');
      }
      projectPath = args[i + 1];
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    projectPath: projectPath
      ? path.resolve(process.cwd(), projectPath)
      : path.resolve(__dirname, '../tsconfig.json'),
  };
}

function printUsage() {
  const scriptName = path.relative(
    process.cwd(),
    path.resolve(__dirname, 'remove-unused-fields.js')
  );
  console.log(`Usage: node ${scriptName} [--project <tsconfigPath>]`);
  console.log('\nOptions:');
  console.log('  --project, -p   Path to the tsconfig.json file to analyze');
  console.log('  --help, -h      Show this help message');
}

function loadTsConfig(tsconfigPath) {
  if (!fs.existsSync(tsconfigPath)) {
    throw new Error(`Unable to find tsconfig at ${tsconfigPath}`);
  }

  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (configFile.error) {
    throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
  }

  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(tsconfigPath)
  );

  if (parsed.errors.length) {
    const message = parsed.errors
      .map(diag => ts.flattenDiagnosticMessageText(diag.messageText, '\n'))
      .join('\n');
    throw new Error(`Failed to parse tsconfig:\n${message}`);
  }

  return parsed;
}

function createLanguageServiceHost(parsedConfig, projectDir) {
  const fileCache = new Map();

  function getOrCreateFileInfo(fileName) {
    const normalized = path.normalize(fileName);
    let record = fileCache.get(normalized);
    if (record) {
      return record;
    }
    if (!fs.existsSync(normalized)) {
      return null;
    }
    const text = fs.readFileSync(normalized, 'utf8');
    record = { text, version: 0 };
    fileCache.set(normalized, record);
    return record;
  }

  const host = {
    getCompilationSettings: () => parsedConfig.options,
    getScriptFileNames: () => parsedConfig.fileNames,
    getScriptVersion: fileName => {
      const info = fileCache.get(path.normalize(fileName));
      return info ? info.version.toString() : '0';
    },
    getScriptSnapshot: fileName => {
      const normalized = path.normalize(fileName);
      const cached = fileCache.get(normalized);
      if (cached) {
        return ts.ScriptSnapshot.fromString(cached.text);
      }
      const text = ts.sys.readFile(normalized);
      if (text === undefined) {
        return undefined;
      }
      fileCache.set(normalized, { text, version: 0 });
      return ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => projectDir,
    getDefaultLibFileName: options => ts.getDefaultLibFilePath(options),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };

  return { host, fileCache, getOrCreateFileInfo };
}

function applyTextChanges(getFileInfo, fileName, textChanges) {
  if (!textChanges.length) {
    return false;
  }

  const normalized = path.normalize(fileName);
  const info = getFileInfo(normalized);
  if (!info) {
    return false;
  }

  let nextText = info.text;
  const sortedChanges = [...textChanges].sort((a, b) => b.span.start - a.span.start);
  for (const change of sortedChanges) {
    const start = change.span.start;
    const end = start + change.span.length;
    nextText = nextText.slice(0, start) + change.newText + nextText.slice(end);
  }

  if (nextText !== info.text) {
    fs.writeFileSync(normalized, nextText, 'utf8');
    info.text = nextText;
    info.version += 1;
    return true;
  }

  return false;
}

function createDiagnosticKey(diag) {
  const fileName = diag.file ? diag.file.fileName : 'unknown';
  return `${fileName}:${diag.code}:${diag.start ?? 0}:${diag.length ?? 0}`;
}

function run() {
  const { projectPath } = parseArgs();
  const tsconfigPath = path.resolve(projectPath);
  const projectDir = path.dirname(tsconfigPath);
  const parsedConfig = loadTsConfig(tsconfigPath);
  const { host, fileCache, getOrCreateFileInfo } = createLanguageServiceHost(
    parsedConfig,
    projectDir
  );

  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  const formatSettings =
    typeof ts.getDefaultFormatCodeSettings === 'function' ? ts.getDefaultFormatCodeSettings() : {};
  const preferences = {};
  const skippedDiagnostics = new Set();
  let totalFixes = 0;

  function collectDiagnostics() {
    const diagnostics = [];
    for (const fileName of parsedConfig.fileNames) {
      const all = service
        .getSemanticDiagnostics(fileName)
        .concat(service.getSyntacticDiagnostics(fileName))
        .concat(service.getSuggestionDiagnostics(fileName));
      for (const diag of all) {
        if (!diag.file || diag.start === undefined) {
          continue;
        }
        if (targetDiagnosticCodes.has(diag.code)) {
          diagnostics.push(diag);
        }
      }
    }
    diagnostics.sort((a, b) => {
      if (!a.file || !b.file) {
        return 0;
      }
      if (a.file.fileName === b.file.fileName) {
        return (a.start ?? 0) - (b.start ?? 0);
      }
      return a.file.fileName.localeCompare(b.file.fileName);
    });
    return diagnostics;
  }

  while (true) {
    const diagnostics = collectDiagnostics();
    const remaining = diagnostics.filter(
      diag => !skippedDiagnostics.has(createDiagnosticKey(diag))
    );
    if (!remaining.length) {
      break;
    }

    const diagnostic = remaining[0];
    const fileName = diagnostic.file.fileName;
    const start = diagnostic.start ?? 0;
    const length = diagnostic.length ?? 0;
    const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(start);
    const relativePath = path.relative(projectDir, fileName);

    const fixes =
      service.getCodeFixesAtPosition(
        fileName,
        start,
        start + length,
        [diagnostic.code],
        formatSettings,
        preferences
      ) || [];

    if (!fixes.length) {
      console.warn(
        `No code fix available for ${relativePath}:${line + 1}:${character + 1} (${diagnostic.code})`
      );
      skippedDiagnostics.add(createDiagnosticKey(diagnostic));
      continue;
    }

    const fix = fixes[0];
    let applied = false;
    for (const change of fix.changes) {
      const didApply = applyTextChanges(getOrCreateFileInfo, change.fileName, change.textChanges);
      applied = applied || didApply;
    }

    if (applied) {
      totalFixes += 1;
      if (fix.description) {
        console.log(
          `Applied fix "${fix.description}" at ${relativePath}:${line + 1}:${character + 1} (${diagnostic.code})`
        );
      } else {
        console.log(
          `Applied fix at ${relativePath}:${line + 1}:${character + 1} (${diagnostic.code})`
        );
      }
    } else {
      console.warn(
        `Failed to write changes for ${relativePath}:${line + 1}:${character + 1} (${diagnostic.code})`
      );
      skippedDiagnostics.add(createDiagnosticKey(diagnostic));
    }
  }

  console.log(`Finished applying ${totalFixes} unused declaration fix(es).`);
  if (skippedDiagnostics.size) {
    console.warn(
      `${skippedDiagnostics.size} diagnostic(s) could not be fixed automatically. Please review the log above.`
    );
  }
}

try {
  run();
} catch (error) {
  console.error(error.message || error);
  process.exit(1);
}
