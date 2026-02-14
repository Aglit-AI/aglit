export function selectVisualFrameSrc(params: {
  rawFrameSrc: string | null | undefined;
  signedUrl: string | undefined;
  isRemoteUserChat: boolean;
}): string | undefined {
  if (params.isRemoteUserChat) {
    return params.signedUrl ?? undefined;
  }
  return params.rawFrameSrc ?? undefined;
}
