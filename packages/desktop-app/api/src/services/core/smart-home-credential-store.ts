import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';

import { PathManager } from '../../utils/path-manager';

const execFileAsync = promisify(execFile);

const KEYCHAIN_SERVICE = 'Aglit Home Assistant';
const KEYCHAIN_ACCOUNT = 'home-assistant';
const TOKEN_FILE_NAME = 'smart-home.json';

type SmartHomeCredentialRecord = {
  accessToken?: string;
};

const resolveTokenFilePath = (): string =>
  path.join(PathManager.getUserDataPath(), 'security', TOKEN_FILE_NAME);

const readTokenFile = (): SmartHomeCredentialRecord | null => {
  try {
    const filePath = resolveTokenFilePath();
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as SmartHomeCredentialRecord;
  } catch (error) {
    console.warn('⚠️ [SmartHome] Failed to read token file:', error);
    return null;
  }
};

const writeTokenFile = (record: SmartHomeCredentialRecord): void => {
  const filePath = resolveTokenFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
};

const deleteTokenFile = (): void => {
  try {
    const filePath = resolveTokenFilePath();
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (error) {
    console.warn('⚠️ [SmartHome] Failed to delete token file:', error);
  }
};

const readKeychainToken = async (): Promise<string | null> => {
  try {
    const { stdout } = await execFileAsync('security', [
      'find-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      KEYCHAIN_ACCOUNT,
      '-w',
    ]);
    const token = stdout.trim();
    return token.length ? token : null;
  } catch (error) {
    return null;
  }
};

const writeKeychainToken = async (token: string): Promise<void> => {
  const trustedAppPath = process.env.AGLIT_HOME_ASSISTANT_KEYCHAIN_APP_PATH?.trim();
  const args = [
    'add-generic-password',
    '-U',
    '-s',
    KEYCHAIN_SERVICE,
    '-a',
    KEYCHAIN_ACCOUNT,
    '-w',
    token,
  ];
  if (trustedAppPath) {
    args.push('-T', trustedAppPath);
  }
  await execFileAsync('security', args);
};

const deleteKeychainToken = async (): Promise<void> => {
  try {
    await execFileAsync('security', [
      'delete-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      KEYCHAIN_ACCOUNT,
    ]);
  } catch (error) {
    // Swallow errors when the entry doesn't exist.
  }
};

export class SmartHomeCredentialStore {
  async getToken(): Promise<string | null> {
    if (process.platform === 'darwin') {
      return await readKeychainToken();
    }
    const record = readTokenFile();
    return record?.accessToken?.trim() || null;
  }

  async setToken(token: string): Promise<void> {
    const trimmed = token.trim();
    if (!trimmed) {
      await this.clearToken();
      return;
    }

    if (process.platform === 'darwin') {
      await writeKeychainToken(trimmed);
      return;
    }

    writeTokenFile({ accessToken: trimmed });
  }

  async clearToken(): Promise<void> {
    if (process.platform === 'darwin') {
      await deleteKeychainToken();
      return;
    }
    deleteTokenFile();
  }
}
