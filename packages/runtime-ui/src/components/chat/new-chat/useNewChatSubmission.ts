import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionMessageAttachment } from '@aglit-ai/types';
import { isPrivateNativeRuntimeView, privateNativeRuntimeBridge, subscribePrivateNativeRuntimeInvalidation } from '../../../api/private-native-runtime';

export type SubmissionPreview = {
  message: string;
  attachmentNames: string[];
  /** Local object URLs for the submitted files; revoked once the real chat owns the turn. */
  attachments?: SessionMessageAttachment[];
  windowed?: boolean;
  agentName?: string;
};

type PreviewSourceFile = { file: File; name?: string | null; mimeType?: string | null; size?: number | null };

/** Same attachment shape the launched chat renders, backed by object URLs until upload. */
export function buildSubmissionPreviewAttachments(files: PreviewSourceFile[]): SessionMessageAttachment[] {
  return files.map(entry => {
    const url = typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(entry.file) : undefined;
    return {
      name: entry.name || entry.file.name || 'attachment',
      mimeType: entry.mimeType || entry.file.type || 'application/octet-stream',
      size: entry.size ?? entry.file.size,
      ...(url ? { url, previewUrl: url, localUri: url } : {}),
    };
  });
}

export function revokeSubmissionPreviewAttachments(submission: SubmissionPreview | null | undefined) {
  for (const attachment of submission?.attachments ?? []) {
    if (attachment.url?.startsWith('blob:')) URL.revokeObjectURL(attachment.url);
  }
}

export type SubmissionScope = {
  account: string | null;
  workspace: string;
  deviceId: string | null;
  employeeId: string;
  sessionId: string;
  authEpoch: number;
};

/** Only the locally submitted turn may bridge a fresh history authorization read. */
export function useNewChatSubmissionHandoff() {
  const [handoff, setHandoff] = useState<{
    scope: SubmissionScope;
    submission: SubmissionPreview;
    native: ReturnType<typeof privateNativeRuntimeBridge>;
  } | null>(null);
  const retained = useRef<SubmissionPreview | null>(null);
  const replace = useCallback((submission: SubmissionPreview | null) => {
    // The launched chat paints its own data: URLs; local object URLs end with the handoff.
    if (retained.current && retained.current !== submission) {
      const previous = retained.current;
      window.setTimeout(() => revokeSubmissionPreviewAttachments(previous), 1000);
    }
    retained.current = submission;
  }, []);
  const retain = useCallback((scope: SubmissionScope, submission: SubmissionPreview) => {
    replace(submission);
    setHandoff({ scope, submission, native: isPrivateNativeRuntimeView() ? privateNativeRuntimeBridge() : null });
  }, [replace]);
  const release = useCallback((submission: SubmissionPreview) => {
    if (retained.current === submission) replace(null);
    setHandoff(current => current?.submission === submission ? null : current);
  }, [replace]);
  const clear = useCallback(() => {
    replace(null);
    setHandoff(null);
  }, [replace]);
  useEffect(() => subscribePrivateNativeRuntimeInvalidation(clear), [clear]);
  useEffect(() => () => revokeSubmissionPreviewAttachments(retained.current), []);
  const select = (scope: SubmissionScope): SubmissionPreview | null => {
    const native = handoff?.native && isPrivateNativeRuntimeView() && handoff.native === privateNativeRuntimeBridge();
    if (!handoff || (!native && (!scope.account || !scope.deviceId)) || !scope.employeeId || !scope.sessionId)
      return null;
    const retained = handoff.scope;
    return scope.account === retained.account &&
      scope.workspace === retained.workspace &&
      scope.deviceId === retained.deviceId &&
      scope.employeeId === retained.employeeId &&
      scope.sessionId === retained.sessionId &&
      scope.authEpoch === retained.authEpoch
      ? handoff.submission
      : null;
  };
  return { retain, select, release, clear };
}

/** Keep the submitted turn visible while its canonical session is being created. */
export function useNewChatSubmissionPreview() {
  const [pendingSubmission, setPendingSubmission] =
    useState<SubmissionPreview | null>(null);
  const inFlight = useRef(false);
  const beginSubmission = useCallback((submission: SubmissionPreview) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setPendingSubmission(submission);
    return true;
  }, []);
  const endSubmission = useCallback(() => {
    inFlight.current = false;
    setPendingSubmission(null);
  }, []);
  const hideSubmission = useCallback(() => setPendingSubmission(null), []);
  return { pendingSubmission, beginSubmission, hideSubmission, endSubmission };
}
