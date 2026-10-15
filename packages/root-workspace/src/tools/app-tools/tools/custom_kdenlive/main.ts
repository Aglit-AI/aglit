#!/usr/bin/env -S npx ts-node
// @ts-nocheck
import { execFile, execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { runCheckInstallAction } from './actions/check-install';
import { runOpenAppAction } from './actions/open-app';
import { runOpenProjectAction } from './actions/open-project';
import { runRenderProjectAction } from './actions/render-project';
import { runStitchClipsAction } from './actions/stitch-clips';
import { runAddAudioAction } from './actions/add-audio';
import { runAddSubtitlesAction } from './actions/add-subtitles';
import { runSimpleEditAction } from './actions/simple-edit';

const execFileAsync = promisify(execFile);

const DEFAULT_APP_ID = 'org.kde.kdenlive';
const DEFAULT_WAIT_MS = 1000;
const DEFAULT_SUBTITLE_MODE = 'burn';
const DEFAULT_SUBTITLE_LANGUAGE = 'eng';
const DEFAULT_AUDIO_MODE = 'mix';

const parseJson = value => {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const parseValue = value => {
  const trimmed = value.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (trimmed === 'undefined') return undefined;

  if (!trimmed.startsWith('0x') && !trimmed.startsWith('0X')) {
    const numeric = Number(trimmed);
    if (!Number.isNaN(numeric) && trimmed !== '') return numeric;
  }

  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    return parseJson(trimmed);
  }

  return value;
};

const parseCliArgs = (argv = process.argv.slice(2)) => {
  const args = {};

  for (const arg of argv) {
    if (arg.startsWith('--')) continue;
    const trimmed = arg.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          Object.assign(args, parsed);
        }
      } catch {
        // ignore
      }
      break;
    }
  }

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      args[key] = true;
      continue;
    }
    args[key] = parseValue(next);
    i += 1;
  }

  return args;
};

const parseContextEnv = () => {
  if (!process.env.CONTEXT) return {};
  try {
    const parsed = JSON.parse(process.env.CONTEXT);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const resolveToolInput = () => ({ ...parseContextEnv(), ...parseCliArgs() });

const parseString = value => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseNumber = value => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = value => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const hasCommand = command => {
  try {
    const probe = process.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
    execSync(probe, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const runCommand = command => {
  try {
    execSync(command, {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
};

const safeWhich = names => {
  for (const name of names) {
    if (!hasCommand(name)) continue;
    try {
      const probe = process.platform === 'win32' ? `where ${name}` : `which ${name}`;
      const output = execSync(probe, {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
      }).trim();
      if (!output) continue;
      const first = output.split(/\r?\n/)[0]?.trim();
      if (first) return first;
    } catch {
      // ignore and continue
    }
  }
  return undefined;
};

const resolveKdenliveExecutable = explicitPath => {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;

  const envPath = parseString(process.env.KDENLIVE_PATH);
  if (envPath && fs.existsSync(envPath)) return envPath;

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const userProfile = process.env.USERPROFILE || '';
    const candidates = [
      path.join(pf, 'kdenlive', 'bin', 'kdenlive.exe'),
      path.join(pfx86, 'kdenlive', 'bin', 'kdenlive.exe'),
      path.join(userProfile, 'scoop', 'apps', 'kdenlive', 'current', 'bin', 'kdenlive.exe'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return safeWhich(['kdenlive.exe', 'kdenlive']);
  }

  if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/kdenlive.app/Contents/MacOS/kdenlive',
      '/Applications/Kdenlive.app/Contents/MacOS/kdenlive',
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  return safeWhich(['kdenlive']);
};

const installKdenliveBinary = explicitPath => {
  if (resolveKdenliveExecutable(explicitPath)) {
    return { installed: true, attempts: [] };
  }

  const commands = [];
  if (process.platform === 'win32') {
    if (hasCommand('winget')) {
      commands.push({
        method: 'winget',
        command:
          'winget install --id KDE.Kdenlive --exact --accept-source-agreements --accept-package-agreements --silent',
      });
    }
    if (hasCommand('choco')) {
      commands.push({ method: 'choco', command: 'choco install kdenlive -y' });
    }
    if (hasCommand('scoop')) {
      commands.push({ method: 'scoop', command: 'scoop install kdenlive' });
    }
  } else if (process.platform === 'darwin') {
    if (hasCommand('brew')) {
      commands.push({ method: 'brew', command: 'brew install --cask kdenlive' });
    }
  } else {
    if (hasCommand('flatpak')) {
      commands.push({ method: 'flatpak', command: 'flatpak install -y flathub org.kde.kdenlive' });
    }
    if (hasCommand('apt-get')) {
      commands.push({ method: 'apt-get', command: 'apt-get install -y kdenlive' });
    }
    if (hasCommand('dnf')) {
      commands.push({ method: 'dnf', command: 'dnf install -y kdenlive' });
    }
    if (hasCommand('pacman')) {
      commands.push({ method: 'pacman', command: 'pacman -S --noconfirm kdenlive' });
    }
  }

  const attempts = [];
  for (const candidate of commands) {
    attempts.push(candidate.method);
    const ok = runCommand(candidate.command);
    if (!ok) continue;
    if (resolveKdenliveExecutable(explicitPath)) {
      return { installed: true, attempts };
    }
  }

  return { installed: false, attempts };
};

const ensureKdenliveExecutable = explicitPath => {
  const existing = resolveKdenliveExecutable(explicitPath);
  if (existing) {
    return { kdenlivePath: existing, installedNow: false, attempts: [] };
  }

  const installResult = installKdenliveBinary(explicitPath);
  const resolved = resolveKdenliveExecutable(explicitPath);
  if (resolved) {
    return {
      kdenlivePath: resolved,
      installedNow: installResult.installed,
      attempts: installResult.attempts,
    };
  }

  const attempted = installResult.attempts.length ? installResult.attempts.join(', ') : 'none';
  throw new Error(
    `Kdenlive is not installed and auto-install did not complete (attempted: ${attempted}).`
  );
};

const resolveFfmpegExecutable = (explicitPath, kdenlivePath) => {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;

  const envPath = parseString(process.env.FFMPEG_PATH);
  if (envPath && fs.existsSync(envPath)) return envPath;

  if (kdenlivePath) {
    const inSameDir = path.join(
      path.dirname(kdenlivePath),
      process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
    );
    if (fs.existsSync(inSameDir)) return inSameDir;
  }

  return safeWhich(process.platform === 'win32' ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg']);
};

const resolveFfprobeExecutable = (explicitPath, ffmpegPath, kdenlivePath) => {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;

  const envPath = parseString(process.env.FFPROBE_PATH);
  if (envPath && fs.existsSync(envPath)) return envPath;

  if (ffmpegPath) {
    const sibling = path.join(
      path.dirname(ffmpegPath),
      process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
    );
    if (fs.existsSync(sibling)) return sibling;
  }

  if (kdenlivePath) {
    const inSameDir = path.join(
      path.dirname(kdenlivePath),
      process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
    );
    if (fs.existsSync(inSameDir)) return inSameDir;
  }

  return safeWhich(process.platform === 'win32' ? ['ffprobe.exe', 'ffprobe'] : ['ffprobe']);
};

const normalizeClip = (value, index) => {
  if (typeof value === 'string') {
    const clipPath = value.trim();
    if (!clipPath) {
      throw new Error(`clips[${index}] path is empty.`);
    }
    return { path: clipPath };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`clips[${index}] must be a string path or object.`);
  }
  const clipPath = parseString(value.path);
  if (!clipPath) {
    throw new Error(`clips[${index}].path is required.`);
  }
  const startSec = parseNumber(value.startSec);
  const endSec = parseNumber(value.endSec);
  if (startSec !== undefined && startSec < 0) {
    throw new Error(`clips[${index}].startSec must be >= 0.`);
  }
  if (endSec !== undefined && endSec <= 0) {
    throw new Error(`clips[${index}].endSec must be > 0.`);
  }
  if (startSec !== undefined && endSec !== undefined && endSec <= startSec) {
    throw new Error(`clips[${index}] endSec must be greater than startSec.`);
  }
  return { path: clipPath, startSec, endSec };
};

const normalizeInput = raw => {
  const action = parseString(raw.action) || 'check_install';
  const allowed = [
    'check_install',
    'open_app',
    'open_project',
    'render_project',
    'stitch_clips',
    'add_audio',
    'add_subtitles',
    'simple_edit',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const clipsRaw = Array.isArray(raw.clips) ? raw.clips : undefined;
  const clips = clipsRaw ? clipsRaw.map((clip, index) => normalizeClip(clip, index)) : undefined;

  const input = {
    action,
    appId: parseString(raw.appId) || DEFAULT_APP_ID,
    waitMs: parseNumber(raw.waitMs) ?? DEFAULT_WAIT_MS,
    overwrite: parseBoolean(raw.overwrite) ?? false,
    keepIntermediate: parseBoolean(raw.keepIntermediate) ?? false,
    renderPreset: parseString(raw.renderPreset),
    renderAsync: parseBoolean(raw.renderAsync) ?? false,
    projectPath: parseString(raw.projectPath),
    outputPath: parseString(raw.outputPath),
    videoPath: parseString(raw.videoPath),
    audioPath: parseString(raw.audioPath),
    audioMode: parseString(raw.audioMode) || DEFAULT_AUDIO_MODE,
    audioOffsetSec: parseNumber(raw.audioOffsetSec) ?? 0,
    subtitlePath: parseString(raw.subtitlePath),
    subtitleMode: parseString(raw.subtitleMode) || DEFAULT_SUBTITLE_MODE,
    subtitleLanguage: parseString(raw.subtitleLanguage) || DEFAULT_SUBTITLE_LANGUAGE,
    timeoutMs: parseNumber(raw.timeoutMs),
    noWelcome: parseBoolean(raw.noWelcome) ?? true,
    kdenlivePath: parseString(raw.kdenlivePath),
    ffmpegPath: parseString(raw.ffmpegPath),
    ffprobePath: parseString(raw.ffprobePath),
    clips,
  };

  if (!['mix', 'replace'].includes(input.audioMode)) {
    throw new Error('audioMode must be "mix" or "replace".');
  }
  if (!['burn', 'soft'].includes(input.subtitleMode)) {
    throw new Error('subtitleMode must be "burn" or "soft".');
  }
  if (input.waitMs < 0 || input.waitMs > 120000) {
    throw new Error('waitMs must be between 0 and 120000.');
  }
  if (
    input.timeoutMs !== undefined &&
    (input.timeoutMs < 0 || input.timeoutMs > 24 * 60 * 60 * 1000)
  ) {
    throw new Error('timeoutMs must be between 0 and 86400000.');
  }

  return input;
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const ensureFileExists = (filePath, label) => {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`${label} not found: ${filePath || '<empty>'}`);
  }
};

const ensureOutputReady = (outputPath, overwrite) => {
  if (!outputPath) {
    throw new Error('outputPath is required.');
  }
  if (fs.existsSync(outputPath) && !overwrite) {
    throw new Error(`Output file already exists: ${outputPath}. Set overwrite=true to replace it.`);
  }
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
};

const runExecutable = async (command, args, options: { timeoutMs?: number } = {}) => {
  try {
    return await execFileAsync(command, args, {
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      timeout: options.timeoutMs,
    });
  } catch (error) {
    const stdout = typeof error?.stdout === 'string' ? error.stdout : '';
    const stderr = typeof error?.stderr === 'string' ? error.stderr : '';
    const details = [stderr, stdout].filter(Boolean).join('\n').trim();
    throw new Error(`Command failed: ${command} ${args.join(' ')}${details ? `\n${details}` : ''}`);
  }
};

const toConcatFileLine = filePath => {
  const normalized = path.resolve(filePath).replace(/\\/g, '/');
  const escaped = normalized.replace(/'/g, "'\\''");
  return `file '${escaped}'`;
};

const probeMedia = async (ffprobePath, inputPath) => {
  if (!ffprobePath) return null;
  const { stdout } = await runExecutable(ffprobePath, [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_streams',
    inputPath,
  ]);
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
};

const getPrimaryVideoDimensions = async (ffprobePath, inputPath) => {
  const media = await probeMedia(ffprobePath, inputPath);
  const stream = media?.streams?.find(item => item.codec_type === 'video');
  if (!stream || !Number.isFinite(stream.width) || !Number.isFinite(stream.height)) {
    return null;
  }
  return { width: Number(stream.width), height: Number(stream.height) };
};

const hasAudioStream = async (ffprobePath, inputPath) => {
  const media = await probeMedia(ffprobePath, inputPath);
  if (!media?.streams || !Array.isArray(media.streams)) {
    return false;
  }
  return media.streams.some(item => item.codec_type === 'audio');
};

const buildNormalizeVideoFilter = targetDimensions => {
  if (!targetDimensions) {
    return 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1';
  }
  const w = Math.max(2, Math.floor(targetDimensions.width / 2) * 2);
  const h = Math.max(2, Math.floor(targetDimensions.height / 2) * 2);
  return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
};

const prepareClipForConcat = async (ffmpegPath, clip, preparedPath, targetDimensions) => {
  const trimArgs = [];
  if (clip.startSec !== undefined) trimArgs.push('-ss', String(clip.startSec));
  trimArgs.push('-i', clip.path);
  if (clip.endSec !== undefined && clip.startSec !== undefined) {
    trimArgs.push('-t', String(clip.endSec - clip.startSec));
  } else if (clip.endSec !== undefined) {
    trimArgs.push('-t', String(clip.endSec));
  }

  const vf = buildNormalizeVideoFilter(targetDimensions);
  const args = [
    '-y',
    ...trimArgs,
    '-vf',
    vf,
    '-r',
    '30',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    preparedPath,
  ];
  await runExecutable(ffmpegPath, args);
};

const stitchClipsInternal = async (input, paths) => {
  if (!input.clips || input.clips.length === 0) {
    throw new Error('stitch_clips requires clips (array of paths or clip objects).');
  }
  if (!paths.ffmpegPath) {
    throw new Error('FFmpeg was not found. Install FFmpeg or set ffmpegPath/FFMPEG_PATH.');
  }
  ensureOutputReady(input.outputPath, input.overwrite);

  for (const clip of input.clips) {
    ensureFileExists(clip.path, 'Clip');
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-kdenlive-stitch-'));
  const prepared = [];
  const warnings = [];
  try {
    const target = await getPrimaryVideoDimensions(paths.ffprobePath, input.clips[0].path);
    if (!target) {
      warnings.push(
        'Could not read video dimensions via ffprobe. Using source dimensions per clip.'
      );
    }

    for (let i = 0; i < input.clips.length; i += 1) {
      const outPath = path.join(tempDir, `clip-${String(i + 1).padStart(3, '0')}.mp4`);
      await prepareClipForConcat(paths.ffmpegPath, input.clips[i], outPath, target);
      prepared.push(outPath);
    }

    const listPath = path.join(tempDir, 'concat-list.txt');
    const listContent = prepared.map(toConcatFileLine).join('\n');
    fs.writeFileSync(listPath, `${listContent}\n`, 'utf8');

    const concatArgs = [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      input.outputPath,
    ];
    await runExecutable(paths.ffmpegPath, concatArgs, { timeoutMs: input.timeoutMs });
  } finally {
    if (!input.keepIntermediate) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  return {
    outputPath: input.outputPath,
    warnings,
    message: `Stitched ${input.clips.length} clip(s) into ${input.outputPath}.`,
  };
};

const addAudioInternal = async (input, paths) => {
  if (!paths.ffmpegPath) {
    throw new Error('FFmpeg was not found. Install FFmpeg or set ffmpegPath/FFMPEG_PATH.');
  }
  if (!input.videoPath) throw new Error('add_audio requires videoPath.');
  if (!input.audioPath) throw new Error('add_audio requires audioPath.');
  ensureFileExists(input.videoPath, 'Video');
  ensureFileExists(input.audioPath, 'Audio');
  ensureOutputReady(input.outputPath, input.overwrite);

  const warnings = [];
  const offset = input.audioOffsetSec || 0;
  let mode = input.audioMode;
  if (mode === 'mix') {
    const baseHasAudio = await hasAudioStream(paths.ffprobePath, input.videoPath);
    if (!baseHasAudio) {
      mode = 'replace';
      warnings.push('Input video has no audio stream; falling back to replace mode.');
    }
  }

  if (mode === 'mix') {
    const mixArgs = ['-y', '-i', input.videoPath];
    if (offset !== 0) {
      mixArgs.push('-itsoffset', String(offset));
    }
    mixArgs.push(
      '-i',
      input.audioPath,
      '-filter_complex',
      '[0:a][1:a]amix=inputs=2:duration=first:dropout_transition=2[aout]',
      '-map',
      '0:v:0',
      '-map',
      '[aout]',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-shortest',
      '-movflags',
      '+faststart',
      input.outputPath
    );
    await runExecutable(paths.ffmpegPath, mixArgs, { timeoutMs: input.timeoutMs });
  } else {
    const replaceArgs = ['-y', '-i', input.videoPath];
    if (offset !== 0) {
      replaceArgs.push('-itsoffset', String(offset));
    }
    replaceArgs.push(
      '-i',
      input.audioPath,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-shortest',
      '-movflags',
      '+faststart',
      input.outputPath
    );
    await runExecutable(paths.ffmpegPath, replaceArgs, { timeoutMs: input.timeoutMs });
  }

  return {
    outputPath: input.outputPath,
    warnings,
    message: `Added audio to video (${mode} mode).`,
  };
};

const escapeSubtitlePathForFilter = subtitlePath => {
  const absolute = path.resolve(subtitlePath);
  return absolute.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
};

const addSubtitlesInternal = async (input, paths) => {
  if (!paths.ffmpegPath) {
    throw new Error('FFmpeg was not found. Install FFmpeg or set ffmpegPath/FFMPEG_PATH.');
  }
  if (!input.videoPath) throw new Error('add_subtitles requires videoPath.');
  if (!input.subtitlePath) throw new Error('add_subtitles requires subtitlePath.');
  ensureFileExists(input.videoPath, 'Video');
  ensureFileExists(input.subtitlePath, 'Subtitle');
  ensureOutputReady(input.outputPath, input.overwrite);

  if (input.subtitleMode === 'burn') {
    const escapedSubPath = escapeSubtitlePathForFilter(input.subtitlePath);
    const burnArgs = [
      '-y',
      '-i',
      input.videoPath,
      '-vf',
      `subtitles='${escapedSubPath}'`,
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'copy',
      '-movflags',
      '+faststart',
      input.outputPath,
    ];
    await runExecutable(paths.ffmpegPath, burnArgs, { timeoutMs: input.timeoutMs });
  } else {
    const softArgs = [
      '-y',
      '-i',
      input.videoPath,
      '-i',
      input.subtitlePath,
      '-map',
      '0:v:0',
      '-map',
      '0:a?',
      '-map',
      '1:0',
      '-c:v',
      'copy',
      '-c:a',
      'copy',
      '-c:s',
      'mov_text',
      '-metadata:s:s:0',
      `language=${input.subtitleLanguage || DEFAULT_SUBTITLE_LANGUAGE}`,
      '-movflags',
      '+faststart',
      input.outputPath,
    ];
    await runExecutable(paths.ffmpegPath, softArgs, { timeoutMs: input.timeoutMs });
  }

  return {
    outputPath: input.outputPath,
    message: `Added subtitles (${input.subtitleMode} mode).`,
  };
};

const simpleEditInternal = async (input, paths) => {
  if (!input.clips || input.clips.length === 0) {
    throw new Error('simple_edit requires clips.');
  }
  if (!input.outputPath) {
    throw new Error('simple_edit requires outputPath.');
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-kdenlive-simple-'));
  const steps = [];
  const warnings = [];
  try {
    const stitchedPath = path.join(tempDir, 'step-1-stitched.mp4');
    const stitched = await stitchClipsInternal(
      {
        ...input,
        action: 'stitch_clips',
        outputPath: stitchedPath,
        overwrite: true,
      },
      paths
    );
    steps.push(stitched.message);
    if (stitched.warnings?.length) warnings.push(...stitched.warnings);

    let currentPath = stitchedPath;

    if (input.audioPath) {
      const audioOut = path.join(tempDir, 'step-2-audio.mp4');
      const audioStep = await addAudioInternal(
        {
          ...input,
          action: 'add_audio',
          videoPath: currentPath,
          outputPath: audioOut,
          overwrite: true,
        },
        paths
      );
      currentPath = audioOut;
      steps.push(audioStep.message);
      if (audioStep.warnings?.length) warnings.push(...audioStep.warnings);
    }

    if (input.subtitlePath) {
      const subtitleOut = path.join(tempDir, 'step-3-subtitles.mp4');
      const subtitleStep = await addSubtitlesInternal(
        {
          ...input,
          action: 'add_subtitles',
          videoPath: currentPath,
          outputPath: subtitleOut,
          overwrite: true,
        },
        paths
      );
      currentPath = subtitleOut;
      steps.push(subtitleStep.message);
    }

    ensureOutputReady(input.outputPath, input.overwrite);
    fs.copyFileSync(currentPath, input.outputPath);

    return {
      outputPath: input.outputPath,
      steps,
      warnings,
      message: `Created edited output at ${input.outputPath}.`,
    };
  } finally {
    if (!input.keepIntermediate) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
};

const openKdenlive = async (kdenlivePath, args, waitMs) => {
  const child = spawn(kdenlivePath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  if (waitMs > 0) {
    await sleep(waitMs);
  }
  return child.pid;
};

const renderProject = async (input, kdenlivePath) => {
  if (!input.projectPath) throw new Error('render_project requires projectPath.');
  if (!input.outputPath) throw new Error('render_project requires outputPath.');
  ensureFileExists(input.projectPath, 'Project');
  ensureOutputReady(input.outputPath, input.overwrite);

  const args = [];
  if (input.noWelcome) {
    args.push('--no-welcome');
  }
  args.push('--render');
  if (input.renderPreset) {
    args.push('--render-preset', input.renderPreset);
  }
  if (input.renderAsync) {
    args.push('--render-async');
  }
  args.push(input.projectPath, input.outputPath);

  await runExecutable(kdenlivePath, args, { timeoutMs: input.timeoutMs });

  return {
    rendered: true,
    outputPath: input.outputPath,
    message: input.renderAsync
      ? 'Started asynchronous render via Kdenlive.'
      : 'Rendered project via Kdenlive.',
  };
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let kdenlivePath = resolveKdenliveExecutable(input.kdenlivePath);
  let ffmpegPath = resolveFfmpegExecutable(input.ffmpegPath, kdenlivePath);
  let ffprobePath = resolveFfprobeExecutable(input.ffprobePath, ffmpegPath, kdenlivePath);

  const output: Record<string, any> = {
    success: true,
    action: input.action,
    appId: input.appId,
    installed: Boolean(kdenlivePath),
    kdenlivePath,
    ffmpegPath,
    ffprobePath,
    projectPath: input.projectPath,
    outputPath: input.outputPath,
  };

  try {
    if (input.action !== 'check_install' && !kdenlivePath) {
      const ensured = ensureKdenliveExecutable(input.kdenlivePath);
      kdenlivePath = ensured.kdenlivePath;
      ffmpegPath = resolveFfmpegExecutable(input.ffmpegPath, kdenlivePath);
      ffprobePath = resolveFfprobeExecutable(input.ffprobePath, ffmpegPath, kdenlivePath);
      output.installed = true;
      output.kdenlivePath = kdenlivePath;
      output.ffmpegPath = ffmpegPath;
      output.ffprobePath = ffprobePath;
    }

    if (input.action === 'check_install') {
      const actionOutput = await runCheckInstallAction({
        installed: Boolean(kdenlivePath),
        ffmpegPath,
        ffprobePath,
      });
      Object.assign(output, actionOutput);
    } else if (input.action === 'open_app') {
      if (!kdenlivePath) {
        throw new Error('Kdenlive not found. Install Kdenlive or set kdenlivePath/KDENLIVE_PATH.');
      }
      const actionOutput = await runOpenAppAction({
        openApp: async () => ({
          pid: await openKdenlive(
            kdenlivePath!,
            input.noWelcome ? ['--no-welcome'] : [],
            input.waitMs
          ),
        }),
      });
      Object.assign(output, actionOutput);
    } else if (input.action === 'open_project') {
      if (!kdenlivePath) {
        throw new Error('Kdenlive not found. Install Kdenlive or set kdenlivePath/KDENLIVE_PATH.');
      }
      if (!input.projectPath) {
        throw new Error('open_project requires projectPath.');
      }
      ensureFileExists(input.projectPath, 'Project');
      const actionOutput = await runOpenProjectAction({
        openProject: async () => {
          const args = [];
          if (input.noWelcome) args.push('--no-welcome');
          args.push(input.projectPath!);
          return {
            pid: await openKdenlive(kdenlivePath!, args, input.waitMs),
            projectPath: input.projectPath,
          };
        },
      });
      Object.assign(output, actionOutput);
    } else if (input.action === 'render_project') {
      if (!kdenlivePath) {
        throw new Error('Kdenlive not found. Install Kdenlive or set kdenlivePath/KDENLIVE_PATH.');
      }
      const actionOutput = await runRenderProjectAction({
        renderProject: async () => await renderProject(input, kdenlivePath!),
      });
      Object.assign(output, actionOutput);
    } else if (input.action === 'stitch_clips') {
      const actionOutput = await runStitchClipsAction({
        stitchClips: async () => await stitchClipsInternal(input, { ffmpegPath, ffprobePath }),
      });
      Object.assign(output, actionOutput);
    } else if (input.action === 'add_audio') {
      const actionOutput = await runAddAudioAction({
        addAudio: async () => await addAudioInternal(input, { ffmpegPath, ffprobePath }),
      });
      Object.assign(output, actionOutput);
    } else if (input.action === 'add_subtitles') {
      const actionOutput = await runAddSubtitlesAction({
        addSubtitles: async () => await addSubtitlesInternal(input, { ffmpegPath, ffprobePath }),
      });
      Object.assign(output, actionOutput);
    } else if (input.action === 'simple_edit') {
      const actionOutput = await runSimpleEditAction({
        simpleEdit: async () => await simpleEditInternal(input, { ffmpegPath, ffprobePath }),
      });
      Object.assign(output, actionOutput);
    }
  } catch (error) {
    output.success = false;
    output.error = error instanceof Error ? error.message : String(error);
  }

  console.log(JSON.stringify(output, null, 2));
  process.exit(output.success ? 0 : 1);
};

run().catch(error => {
  const output = {
    success: false,
    action: 'check_install',
    appId: DEFAULT_APP_ID,
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(1);
});
