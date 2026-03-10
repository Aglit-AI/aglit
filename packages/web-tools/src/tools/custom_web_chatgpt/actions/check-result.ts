export type ChatgptMediaSnapshot = {
  imageUrls: string[];
  assistantText?: string;
};

export type ChatgptLatestImageCandidate = {
  assistantText?: string;
  assistantPending?: boolean;
  generationActive?: boolean;
  candidate?: {
    src?: string;
    href?: string;
    width?: number;
    height?: number;
  };
};

type RunCheckResultDeps = {
  extractMedia: (windowId: string) => Promise<ChatgptMediaSnapshot>;
  extractLatestAssistantImageCandidate: (windowId: string) => Promise<ChatgptLatestImageCandidate>;
  shouldAbortForInProgressState: (args: {
    assistantText?: string;
    assistantPending: boolean;
    generationActive: boolean;
  }) => boolean;
  assistantTextLooksInProgress: (value?: string) => boolean;
};

export const runCheckResultAction = async (windowId: string, deps: RunCheckResultDeps) => {
  const [media, latest] = await Promise.all([
    deps.extractMedia(windowId).catch((): ChatgptMediaSnapshot => ({ imageUrls: [] })),
    deps
      .extractLatestAssistantImageCandidate(windowId)
      .catch((): ChatgptLatestImageCandidate => ({})),
  ]);
  const assistantText = latest.assistantText || media.assistantText;
  const inProgress =
    deps.shouldAbortForInProgressState({
      assistantText,
      assistantPending: Boolean(latest.assistantPending),
      generationActive: Boolean(latest.generationActive),
    }) || deps.assistantTextLooksInProgress(assistantText);
  return {
    imageUrls: media.imageUrls,
    assistantText,
    data: {
      action: 'check_result',
      ready: Boolean(latest.candidate?.src) && !inProgress,
      inProgress,
      hasCandidate: Boolean(latest.candidate?.src),
      candidateSrc: latest.candidate?.src || null,
      candidateHref: latest.candidate?.href || null,
      candidateWidth: latest.candidate?.width ?? null,
      candidateHeight: latest.candidate?.height ?? null,
      imageCount: media.imageUrls.length,
      generationActive: Boolean(latest.generationActive),
      assistantPending: Boolean(latest.assistantPending),
    },
  };
};
