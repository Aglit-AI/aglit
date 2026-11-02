'use strict';
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');

function descriptor(info, kind) {
  const name = kind === 'development' ? 'AglitDevSceneDelegate' : kind === 'production' ? 'AglitSceneDelegate' : null;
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
function validateArchive({ appPath, expectedBundleId, expectedBuild, expectedVersion, kind }) {
  if (expectedBundleId !== (kind === 'development' ? 'ai.aglit.mobile.dev' : kind === 'production' ? 'ai.aglit.mobile' : null) ||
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
  const symbols = execFileSync('/usr/bin/nm', ['-gjU', '-s', '__DATA', '__objc_data', executable], {
    encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
  }).split(/\r?\n/);
  const symbol = '_OBJC_CLASS_$__TtC' + module.length + module + scene.name.length + scene.name;
  if (!symbols.includes(symbol)) throw Error('Declared iOS scene delegate is not compiled into the app');
  return { bundleId: info.CFBundleIdentifier, version: info.CFBundleShortVersionString, build: String(info.CFBundleVersion), sceneDelegate: scene.delegate, javascriptBundle: 'main.jsbundle' };
}
module.exports = { validateSource, validateArchive };
