import { cleanup, render, screen } from "@testing-library/react";
import React from "react";

import { FilePreviewSurface } from "./FilePreviewSurface";

jest.mock("@/components/shared/SecureMedia", () => ({
  SecureAudio: (props: any) => <audio {...props} data-testid="audio" />,
}));
jest.mock("./FileTextPreview", () => ({ FileTextContent: () => null }));
jest.mock("./spreadsheetPreview", () => ({}));

describe("audio file link preview", () => {
  afterEach(cleanup);

  it.each(["song.mp3", "song.wav?download=1", "song.m4a#preview"])(
    "renders playback controls for %s using the authenticated source",
    (filePath) => {
      const sourceUrl = "/session-assets/joe/session/artifacts/audio/song";
      render(<FilePreviewSurface filePath={filePath} sourceUrl={sourceUrl} />);
      const audio = screen.getByTestId("audio") as HTMLAudioElement;
      expect(audio.getAttribute("src")).toBe(sourceUrl);
      expect(audio.controls).toBe(true);
    },
  );
});
