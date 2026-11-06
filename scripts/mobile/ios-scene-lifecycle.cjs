'use strict';
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');

function descriptor(info, kind) {
  const name = kind === 'development' ? 'AglitDevSceneDelegate' : kind === 'production' || kind === 'staging' ? 'AglitSceneDelegate' : null;
  if (!name) throw Error('Explicit iOS scene kind required');
  const manifest = info.UIApplicationSceneManifest;
  const scenes = manifest?.UISceneConfigurations?.UIWindowSceneSessionRoleApplication;
  if (manifest?.UIApplicationSupportsMultipleScenes !== false || !Array.isArray(scenes) || scenes.length !== 1 ||
      scenes[0].UISceneClassName !== 'UIWindowScene' || typeof scenes[0].UISceneDelegateClassName !== 'string' ||
      !scenes[0].UISceneDelegateClassName.endsWith('.' + name)) throw Error('Required single-window iOS scene declaration missing');
  return { name, delegate: scenes[0].UISceneDelegateClassName };
}
function readInfo(file) {
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024 }));
}
function validateSource({ iosRoot, kind }) {
  const scene = descriptor(readInfo(path.join(iosRoot, 'AglitAI/Info.plist')), kind);
  const source = fs.readFileSync(path.join(iosRoot, 'AglitAI/AppDelegate.swift'), 'utf8');
  if (!new RegExp('\\bclass\\s+' + scene.name + '\\s*:').test(source) ||
      !source.includes('preparedWindow.windowScene = windowScene') ||
      !source.includes('preparedWindow.makeKeyAndVisible()')) throw Error('Declared iOS scene delegate is not present in native source');
  return scene;
}
function compiledSceneDelegateMetadata(text, runtimeName) {
  const sections = text.split(/^Contents of /m).filter(section =>
    /^\(__DATA(?:_CONST)?,__objc_classlist\) section\r?\n/.test(section));
  const escaped = runtimeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return sections.some(section => section.split(/\r?\n(?=[0-9a-fA-F]{8,16} 0x[0-9a-fA-F]+\r?\n)/).some(record => {
    const primary = record.split(/^Meta Class\s*$/m)[0];
    const flags = /^        flags\s+0x[0-9a-fA-F]+([^\r\n]*)$/m.exec(primary);
    return /^[0-9a-fA-F]{8,16} 0x[0-9a-fA-F]+\r?\n/.test(primary) &&
      /^    isa\s+0x[1-9a-fA-F][0-9a-fA-F]*\s*$/m.test(primary) &&
      /^    superclass\s+0x[0-9a-fA-F]+ _OBJC_CLASS_\$_UIResponder\s*$/m.test(primary) &&
      /^    data\s+0x[1-9a-fA-F][0-9a-fA-F]* Swift class\s*$/m.test(primary) &&
      flags && !/\bRO_META\b/.test(flags[1]) &&
      new RegExp('^        name\\s+0x[0-9a-fA-F]+ ' + escaped + '\\s*$', 'm').test(primary) &&
      /^        baseMethods\s+0x[1-9a-fA-F][0-9a-fA-F]*\r?\n\s+entsize[^\r\n]*\r?\n\s+count\s+[1-9][0-9]*\s*$/m.test(primary) &&
      /^                name\s+0x[0-9a-fA-F]+ UIWindowSceneDelegate\s*$/m.test(primary);
  }));
}
function validateArchive({ appPath, expectedBundleId, expectedBuild, expectedVersion, kind }) {
  if (expectedBundleId !== (kind === 'development' ? 'ai.aglit.mobile.dev' : kind === 'production' ? 'ai.aglit.mobile' : kind === 'staging' ? 'ai.aglit.mobile.staging' : null) ||
      !/^[1-9][0-9]*$/.test(String(expectedBuild))) throw Error('Explicit iOS app identity required');
  const info = readInfo(path.join(appPath, 'Info.plist'));
  if (info.CFBundleIdentifier !== expectedBundleId || String(info.CFBundleVersion) !== String(expectedBuild) ||
      expectedVersion !== undefined && info.CFBundleShortVersionString !== expectedVersion ||
      typeof info.CFBundleExecutable !== 'string' || path.basename(info.CFBundleExecutable) !== info.CFBundleExecutable) throw Error('Archived iOS app identity differs');
  const scene = descriptor(info, kind);
  const module = scene.delegate.slice(0, -(scene.name.length + 1));
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(module)) throw Error('Archived iOS scene class is unresolved');
  const executable = path.join(appPath, info.CFBundleExecutable);
  const bundle = path.join(appPath, 'main.jsbundle');
  for (const file of [executable, bundle]) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1) throw Error('Archived iOS executable or JavaScript bundle missing');
  }
  // Objective-C class metadata survives Release symbol stripping. Require the
  // compiled class itself, rather than a source/plist string in the executable.
  const symbols = execFileSync('/usr/bin/nm', ['-jU', '-s', '__DATA', '__objc_data', executable], {
    encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
  }).split(/\r?\n/);
  const symbol = '_OBJC_CLASS_$__TtC' + module.length + module + scene.name.length + scene.name;
  if (!symbols.includes(symbol)) {
    // Release stripping removes local class symbols, but UIKit still needs the
    // actual class-list metadata. Inspect that structure, never raw strings.
    const metadata = execFileSync('/usr/bin/otool', ['-ov', executable], {
      encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024,
    });
    if (!compiledSceneDelegateMetadata(metadata, symbol.slice('_OBJC_CLASS_$_'.length))) {
      throw Error('Declared iOS scene delegate is not compiled into the app');
    }
  }
  return { bundleId: info.CFBundleIdentifier, version: info.CFBundleShortVersionString, build: String(info.CFBundleVersion), sceneDelegate: scene.delegate, javascriptBundle: 'main.jsbundle' };
}
module.exports = { validateSource, validateArchive, compiledSceneDelegateMetadata };
