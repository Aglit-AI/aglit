export type MeridianProofFrame = {
  sessionAssetUri?: string;
  localPath?: string;
};

export type MeridianProofResult = {
  frame: MeridianProofFrame;
  screenshotSize?: {
    width: number;
    height: number;
  };
  source: string;
};

type CaptureMeridianProofWithDesktopFallbackArgs<TSession, TInput, TDesktopView> = {
  session: TSession;
  input: TInput;
  hasBrowserSession: boolean;
  captureBrowserProof: (session: TSession, reason: string) => Promise<MeridianProofResult>;
  captureDesktopView: (input: TInput) => Promise<TDesktopView | null>;
  mapDesktopViewToFrame: (desktopView: TDesktopView) => MeridianProofFrame | null;
  hasFrameRef: (frame: MeridianProofFrame) => boolean;
  reason: string;
};

export const captureMeridianProofWithDesktopFallback = async <TSession, TInput, TDesktopView>({
  session,
  input,
  hasBrowserSession,
  captureBrowserProof,
  captureDesktopView,
  mapDesktopViewToFrame,
  hasFrameRef,
  reason,
}: CaptureMeridianProofWithDesktopFallbackArgs<
  TSession,
  TInput,
  TDesktopView
>): Promise<MeridianProofResult> => {
  const browserProof = hasBrowserSession
    ? await captureBrowserProof(session, reason).catch(() => ({
        frame: {},
        screenshotSize: undefined,
        source: 'none',
      }))
    : {
        frame: {},
        screenshotSize: undefined,
        source: 'none',
      };

  const desktopView = await captureDesktopView(input).catch(() => null);
  const desktopFrame = desktopView ? mapDesktopViewToFrame(desktopView) : null;
  if (desktopFrame && hasFrameRef(desktopFrame)) {
    return {
      frame: desktopFrame,
      screenshotSize: undefined,
      source: 'desktop_view',
    };
  }

  if (hasFrameRef(browserProof.frame)) {
    return browserProof;
  }

  return browserProof;
};

export const describeMeridianProofSource = (
  proof: { frame: MeridianProofFrame; source: string },
  options: {
    browserAvailableText: string;
    desktopAvailableText: string;
    missingText: string;
  },
  hasFrameRef: (frame: MeridianProofFrame) => boolean
): string => {
  if (!hasFrameRef(proof.frame)) {
    return options.missingText;
  }
  return proof.source === 'desktop_view'
    ? options.desktopAvailableText
    : options.browserAvailableText;
};
