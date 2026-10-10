import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";

/** Preserve each playback result, including repeated exports with the same filename. */
export function copyAudioPlaybackAsset(
  sourcePath: string,
  sessionPath: string,
): string {
  if (!fs.statSync(sourcePath).isFile()) {
    throw new Error("Audio playback requires a file.");
  }
  const relativePath = path.posix.join(
    "artifacts",
    "audio",
    randomUUID(),
    path.basename(sourcePath),
  );
  const destination = path.join(sessionPath, relativePath);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  try {
    fs.copyFileSync(sourcePath, destination, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    fs.rmSync(path.dirname(destination), { recursive: true, force: true });
    throw error;
  }
  return relativePath;
}
