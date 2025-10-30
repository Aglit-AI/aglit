import { inject, injectable } from 'tsyringe';

import { LiveStreamStateService } from './live-stream-state-service';
import { extractTerminalText, resolveTerminalStreamContext } from '../../utils/stream-snapshot-utils';

interface TerminalContextDeps {
  agentId: string;
  sessionId: string;
  safeWrite: (event: Record<string, unknown>) => void;
  markTerminalStreamEnabled: (sessionId: string, streamId: string) => boolean;
  markTerminalStreamDisabled: (sessionId: string, streamId: string) => boolean;
}

@injectable()
export class LiveStreamTerminalService {
  constructor(
    @inject(LiveStreamStateService)
    private readonly liveStreamStateService: LiveStreamStateService
  ) {}

  handleToolStart(
    payloadData: Record<string, any>,
    context: TerminalContextDeps
  ): boolean {
    const terminalContext = resolveTerminalStreamContext(context.sessionId, payloadData);
    if (!terminalContext) {
      return false;
    }

    const { streamId, title, metadata } = terminalContext;
    const streamMetadata = { ...metadata };
    if (!payloadData.metadata || typeof payloadData.metadata !== 'object') {
      payloadData.metadata = {};
    }
    Object.assign(payloadData.metadata as Record<string, unknown>, streamMetadata);
    (payloadData.metadata as Record<string, unknown>).streamId = streamId;
    if (
      typeof payloadData.terminalSessionId !== 'string' &&
      typeof streamMetadata.terminalSessionId === 'string'
    ) {
      payloadData.terminalSessionId = streamMetadata.terminalSessionId as string;
    }

    const hasInteractiveTerminalSession =
      typeof streamMetadata.terminalSessionId === 'string' &&
      streamMetadata.terminalSessionId.trim().length > 0;

    if (!hasInteractiveTerminalSession) {
      return false;
    }

    const toolName =
      typeof payloadData?.toolName === 'string' ? payloadData.toolName : null;

    // Don't persist placeholder text to state.json - it blocks the real terminal backlog
    // from being loaded by enrichWithTerminalBacklogs(). The first actual terminal output
    // will create the stream entry with real content.
    //
    // Keeping this code commented for reference, but the SSE 'init' event will send
    // the terminal backlog which creates the proper stream entry.
    //
    // this.liveStreamStateService.persistLiveStreamSnapshot(
    //   context.agentId,
    //   context.sessionId,
    //   streamId,
    //   {
    //     streamType: 'terminal',
    //     title,
    //     toolName: toolName || title,
    //     status: 'running',
    //     updatedAt: Date.now(),
    //     media: {
    //       kind: 'text',
    //       text: `🔌 ${toolName || 'Terminal stream ready'}`,
    //       label: title,
    //       format: 'plain',
    //       metadata: Object.keys(streamMetadata).length > 0 ? streamMetadata : null,
    //     },
    //     interaction: {
    //       actions: ['type'],
    //       target: 'terminal',
    //       requiresFocus: true,
    //     },
    //   }
    // );

    const enableMetadata =
      Object.keys(streamMetadata).length > 0 ? streamMetadata : null;
    if (context.markTerminalStreamEnabled(context.sessionId, streamId)) {
      context.safeWrite({
        type: 'terminal_stream_enable',
        data: {
          sessionId: context.sessionId,
          streamId,
          toolName: toolName || title,
          terminalSessionId: streamMetadata.terminalSessionId,
          metadata: enableMetadata,
        },
      });
    }

    return true;
  }

  handleToolCompletion(
    payloadData: Record<string, any>,
    isError: boolean,
    context: TerminalContextDeps
  ): boolean {
    const terminalContext = resolveTerminalStreamContext(context.sessionId, payloadData);
    if (!terminalContext) {
      return false;
    }

    const { streamId, title, metadata } = terminalContext;
    const streamMetadata = { ...metadata };
    if (!payloadData.metadata || typeof payloadData.metadata !== 'object') {
      payloadData.metadata = {};
    }
    Object.assign(payloadData.metadata as Record<string, unknown>, streamMetadata);
    if (
      typeof payloadData.terminalSessionId !== 'string' &&
      typeof streamMetadata.terminalSessionId === 'string'
    ) {
      payloadData.terminalSessionId = streamMetadata.terminalSessionId as string;
    }

    const textOutput = extractTerminalText(payloadData);

    const mediaPayload = (message: string) => ({
      kind: 'text' as const,
      text: message,
      label: title,
      format: 'plain',
      metadata: Object.keys(streamMetadata).length > 0 ? streamMetadata : null,
    });

    const hasInteractiveTerminalSession =
      typeof streamMetadata.terminalSessionId === 'string' &&
      streamMetadata.terminalSessionId.trim().length > 0;

    const toolName =
      typeof payloadData?.toolName === 'string' ? payloadData.toolName : null;

    // NOTE: Do NOT persist tool result text as terminal stream media.
    // Terminal streams get their content from PTY SSE events via terminal-stream-router,
    // not from tool completion events. Persisting tool result text here causes tool outputs
    // to be incorrectly displayed in terminal stream UI instead of actual PTY content.
    // See: packages/desktop-app/api/src/routers/terminal-stream-router.ts
    //
    // The terminal stream is already created in handleToolStart() with initial "ready" text.
    // The actual terminal content comes from SSE events that update the stream in real-time.

    // Keeping this commented out to show what was removed:
    // if (hasInteractiveTerminalSession) {
    //   this.liveStreamStateService.persistLiveStreamSnapshot(
    //     context.agentId,
    //     context.sessionId,
    //     streamId,
    //     {
    //       streamType: 'terminal',
    //       title,
    //       toolName: toolName || title,
    //       status: 'running',
    //       updatedAt: Date.now(),
    //       media: mediaPayload(
    //         textOutput ||
    //           (isError
    //             ? '⚠️ Terminal stream reported an error.'
    //             : 'Terminal stream active')
    //       ),
    //       interaction: {
    //         actions: ['type'],
    //         target: 'terminal',
    //         requiresFocus: true,
    //       },
    //     }
    //   );
    // }

    if (
      hasInteractiveTerminalSession &&
      (streamMetadata.sessionClosed === true || streamMetadata.sessionEnded === true)
    ) {
      const disableMetadata =
        Object.keys(streamMetadata).length > 0 ? { ...streamMetadata } : null;
      if (context.markTerminalStreamDisabled(context.sessionId, streamId)) {
        const exitMessage =
          typeof payloadData?.reason === 'string' &&
          payloadData.reason.trim().toLowerCase() === 'error'
            ? 'Terminal stream encountered an error.'
            : 'Terminal exited.';

        const existingState = this.liveStreamStateService.loadState(
          context.agentId,
          context.sessionId
        );
        const existingSnapshot = existingState[streamId];
        const existingText =
          existingSnapshot &&
          existingSnapshot.media &&
          existingSnapshot.media.kind === 'text' &&
          typeof existingSnapshot.media.text === 'string'
            ? existingSnapshot.media.text
            : '';

        const combinedText = existingText
          ? `${existingText.trimEnd()}\n${exitMessage}`
          : exitMessage;

        const persistedMetadata = disableMetadata ? { ...disableMetadata } : {};
        persistedMetadata.statusMessage = exitMessage;
        persistedMetadata.reason =
          typeof payloadData?.reason === 'string'
            ? payloadData.reason
            : 'session_closed';

        this.liveStreamStateService.persistLiveStreamSnapshot(
          context.agentId,
          context.sessionId,
          streamId,
          {
            streamType: 'terminal',
            title,
            toolName: toolName || title,
            status:
              typeof payloadData?.reason === 'string' &&
              payloadData.reason.trim().toLowerCase() === 'error'
                ? 'error'
                : 'ended',
            updatedAt: Date.now(),
            media: {
              kind: 'text',
              text: combinedText,
              label: title,
              format: 'plain',
              metadata:
                Object.keys(persistedMetadata).length > 0 ? persistedMetadata : null,
            },
            interaction: null,
          }
        );

        context.safeWrite({
          type: 'terminal_stream_disable',
          data: {
            sessionId: context.sessionId,
            streamId,
            toolName: toolName || title,
            terminalSessionId: streamMetadata.terminalSessionId,
            reason: 'session_closed',
            metadata: disableMetadata,
          },
        });
      }
    }

    return true;
  }

  handleTerminalDisable(
    payloadData: Record<string, any>,
    context: TerminalContextDeps
  ): boolean {
    const terminalContext = resolveTerminalStreamContext(context.sessionId, payloadData);
    if (!terminalContext) {
      return false;
    }
    const { streamId, title, metadata } = terminalContext;
    const streamMetadata = { ...metadata };
    const disableMetadata =
      Object.keys(streamMetadata).length > 0 ? streamMetadata : null;
    const toolName =
      typeof payloadData?.toolName === 'string' ? payloadData.toolName : null;

    if (!context.markTerminalStreamDisabled(context.sessionId, streamId)) {
      return true;
    }

    const exitMessage =
      typeof payloadData?.reason === 'string' &&
      payloadData.reason.trim().toLowerCase() === 'error'
        ? 'Terminal stream encountered an error.'
        : 'Terminal exited.';

    const existingState = this.liveStreamStateService.loadState(
      context.agentId,
      context.sessionId
    );
    const existingSnapshot = existingState[streamId];
    const existingText =
      existingSnapshot &&
      existingSnapshot.media &&
      existingSnapshot.media.kind === 'text' &&
      typeof existingSnapshot.media.text === 'string'
        ? existingSnapshot.media.text
        : '';

    const combinedText = existingText
      ? `${existingText.trimEnd()}\n${exitMessage}`
      : exitMessage;

    const persistedMetadata = disableMetadata ? { ...disableMetadata } : {};
    persistedMetadata.statusMessage = exitMessage;
    persistedMetadata.reason =
      typeof payloadData?.reason === 'string'
        ? payloadData.reason
        : 'session_closed';

    this.liveStreamStateService.persistLiveStreamSnapshot(
      context.agentId,
      context.sessionId,
      streamId,
      {
        streamType: 'terminal',
        title,
        toolName: toolName || title,
        status:
          typeof payloadData?.reason === 'string' &&
          payloadData.reason.trim().toLowerCase() === 'error'
            ? 'error'
            : 'ended',
        updatedAt: Date.now(),
        media: {
          kind: 'text',
          text: combinedText,
          label: title,
          format: 'plain',
          metadata: Object.keys(persistedMetadata).length > 0 ? persistedMetadata : null,
        },
        interaction: null,
      }
    );

    context.safeWrite({
      type: 'terminal_stream_disable',
      data: {
        sessionId: context.sessionId,
        streamId,
        toolName: toolName || title,
        terminalSessionId: streamMetadata.terminalSessionId,
        reason: 'session_closed',
        metadata: disableMetadata,
      },
    });

    return true;
  }

  handleTerminalData(
    payloadData: Record<string, any>,
    context: TerminalContextDeps
  ): boolean {
    const terminalContext = resolveTerminalStreamContext(context.sessionId, payloadData);
    if (!terminalContext) {
      return false;
    }

    const { streamId, title, metadata } = terminalContext;
    const streamMetadata = { ...metadata };
    const textOutput = extractTerminalText(payloadData);
    if (!textOutput) {
      return true;
    }

    const toolName =
      typeof payloadData?.toolName === 'string' ? payloadData.toolName : null;

    this.liveStreamStateService.persistLiveStreamSnapshot(
      context.agentId,
      context.sessionId,
      streamId,
      {
        streamType: 'terminal',
        title,
        toolName: toolName || title,
        status: 'running',
        updatedAt: Date.now(),
        media: {
          kind: 'text',
          text: textOutput,
          label: title,
          format: 'plain',
          metadata: Object.keys(streamMetadata).length > 0 ? streamMetadata : null,
        },
        interaction: {
          actions: ['type'],
          target: 'terminal',
          requiresFocus: true,
        },
      }
    );

    return true;
  }
}
