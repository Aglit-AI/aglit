#!/usr/bin/env node

const esbuild = require('esbuild');
const path = require('path');
const fs = require('fs');

const packageDir = path.resolve(__dirname, '..');
const electronDir = path.join(packageDir, 'electron');
const outDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'electron');

const entryPoints = {
  main: path.join(electronDir, 'main.ts'),
  preload: path.join(electronDir, 'preload.ts'),
};

for (const [name, entry] of Object.entries(entryPoints)) {
  if (!fs.existsSync(entry)) {
    console.error(`[build-electron-main] Entry point not found for ${name}: ${entry}`);
    process.exit(1);
  }
}

if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

const isProd = process.env.NODE_ENV === 'production';

async function build() {
  try {
    await esbuild.build({
      entryPoints,
      bundle: true,
      platform: 'node',
      target: 'node20',
      format: 'cjs',
      outdir: outDir,
      outbase: electronDir,
      entryNames: '[name]',
      minify: isProd,
      treeShaking: true,
      sourcemap: false,
      logLevel: 'info',
      external: [
        'electron',
        'better-sqlite3',
        'get-windows',
        '@mapbox/node-pre-gyp',
        'mock-aws-s3',
        'aws-sdk',
        'nock',
        'playwright',
        'ws',
        'fluent-ffmpeg',
        '@ffmpeg-installer/ffmpeg',
        'node-pty',
        'sharp',
        'semver',
        'detect-libc',
      ],
    });

    console.log(`[build-electron-main] Wrote bundled Electron files to ${outDir}`);
  } catch (error) {
    console.error('[build-electron-main] esbuild failed');
    console.error(error);
    process.exit(1);
  }
}

build();
