import { cpSync, rmSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const desktopDist = resolve(__dirname, '../../desktop-app/dist');
const targetDir = resolve(__dirname, '../chat-dist');

rmSync(targetDir, { recursive: true, force: true });
cpSync(desktopDist, targetDir, { recursive: true });
