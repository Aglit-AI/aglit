import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { copyAudioPlaybackAsset } from "./audio-playback-asset";

describe("audio playback assets", () => {
  let directory: string;
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "audio-playback-"));
  });
  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it("copies exact audio bytes into the session without overwriting previous songs", () => {
    const source = path.join(directory, "song.wav");
    const session = path.join(directory, "session");
    const firstSong = Buffer.from("RIFF-first-song");
    fs.writeFileSync(source, firstSong);
    const first = copyAudioPlaybackAsset(source, session);
    fs.writeFileSync(source, "RIFF-second-song");
    const second = copyAudioPlaybackAsset(source, session);
    expect(first).not.toBe(second);
    expect(first.startsWith("artifacts/audio/")).toBe(true);
    expect(fs.readFileSync(path.join(session, first))).toEqual(firstSong);
    expect(fs.readFileSync(path.join(session, second), "utf8")).toBe(
      "RIFF-second-song",
    );
  });

  it("can replay a file already in the session without copying onto itself", () => {
    const source = path.join(directory, "song.mp3");
    fs.writeFileSync(source, "song");
    const first = copyAudioPlaybackAsset(source, directory);
    const replay = copyAudioPlaybackAsset(
      path.join(directory, first),
      directory,
    );
    expect(fs.readFileSync(path.join(directory, replay), "utf8")).toBe("song");
  });

  it("rejects missing files and directories before creating playback artifacts", () => {
    const session = path.join(directory, "session");
    expect(() =>
      copyAudioPlaybackAsset(path.join(directory, "missing.mp3"), session),
    ).toThrow();
    expect(() => copyAudioPlaybackAsset(directory, session)).toThrow(
      "requires a file",
    );
    expect(fs.existsSync(session)).toBe(false);
  });
});
