import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import React from "react";

import { AudioLiveStreamPreview } from "./AudioLiveStreamPreview";

jest.mock("../../shared/SecureMedia", () => {
  const React = require("react");
  return {
    SecureAudio: React.forwardRef(
      ({ onSignedUrlReady, ...props }: any, ref: any) => {
        React.useEffect(() => {
          onSignedUrlReady?.(props.src);
        }, [props.src]);
        return <audio ref={ref} {...props} data-testid="audio" />;
      },
    ),
  };
});

describe("audio preview playback", () => {
  afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
  });

  it("allows a user gesture to start audio before metadata arrives on mobile", async () => {
    const play = jest
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    render(<AudioLiveStreamPreview src="/session-assets/joe/chat/song.mp3" />);
    const button = screen.getByRole("button", {
      name: "Play audio preview",
    }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("shows a playback rejection and lets the user retry", async () => {
    const play = jest
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockRejectedValueOnce(new Error("NotAllowedError"))
      .mockResolvedValue();
    render(<AudioLiveStreamPreview src="/session-assets/joe/chat/song.mp3" />);
    const button = screen.getByRole("button", { name: "Play audio preview" });
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Unable to play this audio. Tap Play to retry.",
    );
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("shows a media load error instead of a silently inert player", () => {
    render(<AudioLiveStreamPreview src="/session-assets/joe/chat/song.mp3" />);
    fireEvent.error(screen.getByTestId("audio"));
    expect(screen.getByRole("alert").textContent).toContain(
      "could not be loaded",
    );
  });
});
