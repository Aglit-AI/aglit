import fs from 'node:fs';
import path from 'node:path';
export function avatarEmotionHint(sessionRoot: string, voiceMode: boolean): string | null {
  if (!voiceMode) return null;
  try {
    const file = path.join(sessionRoot, 'storybook.json');
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 131072) return null;
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    return state.version === 1 && state.enabled === true ? "Avatar mode is enabled. Use the Avatar emotions skill: list the current avatar's available emotions/animations with p1_avatar get (state.actions), then use an appropriate existing clip with play_action(name). Keep reactions subtle; do not invent missing expressions or interrupt speech." : null;
  } catch { return null; }
}
