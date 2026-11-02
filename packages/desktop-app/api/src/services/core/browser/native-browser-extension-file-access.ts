import fs from 'node:fs';
import path from 'node:path';

const maximumPreferencesBytes = 16 * 1024 * 1024;

/** Observe only the exact profile/preference record selected by the official
 * diagnostic. Chrome owns this setting; setup never edits its preferences.
 * ExtensionSettings.file_url_navigation_allowed is a different permission. */
export function hasNativeBrowserExtensionFileAccess(profilePath: string, preferencesPath: string, extensionId: string): boolean {
  if (!/^[a-p]{32}$/.test(extensionId)) throw new Error('Bundled browser extension identity required');
  if (!path.isAbsolute(profilePath) || !['Preferences', 'Secure Preferences'].some(name =>
    preferencesPath === path.join(profilePath, name)) || fs.realpathSync(profilePath) !== profilePath ||
    fs.realpathSync(preferencesPath) !== preferencesPath)
    throw new Error('Original selected Chrome preferences are unavailable.');
  const descriptor = fs.openSync(preferencesPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(descriptor);
    if (!before.isFile() || before.nlink !== 1 || before.size < 2 || before.size > maximumPreferencesBytes)
      throw new Error('Original selected Chrome preferences are unavailable.');
    const bytes = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = fs.readSync(descriptor, bytes, length, bytes.length - length, length);
      if (!read) break;
      length += read;
    }
    const after = fs.fstatSync(descriptor), current = fs.statSync(preferencesPath);
    if (length !== before.size || [after, current].some(info =>
      info.dev !== before.dev || info.ino !== before.ino || info.size !== before.size || info.mtimeMs !== before.mtimeMs))
      throw new Error('Selected Chrome preferences changed; retry setup.');
    const preferences = JSON.parse(bytes.subarray(0, length).toString('utf8'));
    const record = preferences?.extensions?.settings?.[extensionId];
    if (!record || typeof record !== 'object' || Array.isArray(record) ||
      record.allow_file_access !== undefined && typeof record.allow_file_access !== 'boolean')
      throw new Error('Selected Chrome extension preferences differ.');
    return record.allow_file_access === true;
  } finally {
    fs.closeSync(descriptor);
  }
}
