export function selectVisualFrameSrc(params: {
  rawFrameSrc: string | null | undefined;
  signedUrl: string | undefined;
  isRemoteUserChat: boolean;
}): string | undefined {
  if (params.isRemoteUserChat) {
    // Keep rendering from the unsigned asset URL while async signing catches up.
    // This avoids transient src drops in remote chat that can look like flicker.
    return params.signedUrl ?? params.rawFrameSrc ?? undefined;
  }
  return params.rawFrameSrc ?? undefined;
}
