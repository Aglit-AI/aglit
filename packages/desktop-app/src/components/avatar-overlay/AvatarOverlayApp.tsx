/**
 * AvatarOverlayApp
 *
 * Root component for the floating avatar overlay window.
 * Reuses AvatarModeContainer for consistent avatar + game-style dialog display.
 *
 * Features:
 * - Multiple windows: Each session gets its own overlay
 * - Focus-based mic routing: Only focused window receives microphone input
 * - Dynamic resize: Window expands when dialog panel (tool approval) appears
 * - Dialog panel on LEFT, avatar on RIGHT
 */
import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';

import type { LiveStream, SessionPausedAction } from '@aglit-ai/types';
import { Check, GripVertical, Mic, MicOff, Minimize2, X, XCircle } from 'lucide-react';

import { ChatFollowUpPanel } from '../chat/ChatFollowUpPanel';
import { AvatarModeContainer } from '../chat/avatar/AvatarModeContainer';

// Recording state type
type RecordingState = 'idle' | 'starting' | 'connecting' | 'recording' | 'processing' | 'error';

// Window dimensions
const COMPACT_WIDTH = 320;
const EXPANDED_WIDTH = 520;
const WINDOW_HEIGHT = 400;
const DIALOG_PANEL_WIDTH = 200;

// Types for the avatar overlay API
declare global {
  interface Window {
    avatarOverlayAPI?: {
      exit: () => void;
      sendMessage: (message: string) => void;
      onInit: (callback: (state: { agentId: string; sessionId: string }) => void) => () => void;
      onSessionEvent: (callback: (event: { type: string; payload: unknown }) => void) => () => void;
      getState: () => Promise<{
        isActive: boolean;
        agentId: string | null;
        sessionId: string | null;
        position: { x: number; y: number };
        isFocused: boolean;
        windowCount: number;
      }>;
      isFocused: () => Promise<boolean>;
      resizeWindow: (width: number, height: number) => Promise<{ success: boolean }>;
      startVoiceInput: () => void;
      stopVoiceInput: () => void;
      toggleFullscreen: () => Promise<boolean>;
      approveTool: (toolExecutionId: string, tool: unknown, targetSessionId: string) => void;
      rejectTool: (
        toolExecutionId: string,
        reason: string | undefined,
        targetSessionId: string
      ) => void;
      getSessionId: () => string | null;
      platform: string;
    };
  }
}

export function AvatarOverlayApp() {
  // Session state
  const [agentId, setAgentId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [agentName, setAgentName] = useState('Aglit');
  const [isFocused, setIsFocused] = useState(true);

  // Voice/recording state
  const [isListening, setIsListening] = useState(false);
  const [recordingState, setRecordingState] = useState<RecordingState>('idle');
  const [audioLevel, setAudioLevel] = useState(0);
  const [micAudioLevel, setMicAudioLevel] = useState(0);

  // Session processing state
  const [isProcessing, setIsProcessing] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isTTSPlaying, setIsTTSPlaying] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [lastUserMessage, setLastUserMessage] = useState<string | null>(null);
  const [voiceTranscription, setVoiceTranscription] = useState<string | null>(null);

  // Live streams
  const [liveStreams, setLiveStreams] = useState<LiveStream[]>([]);

  // Tool approval state
  const [pendingToolApproval, setPendingToolApproval] = useState<SessionPausedAction | null>(null);
  const [isApproving, setIsApproving] = useState(false);
  const [isRejecting, setIsRejecting] = useState(false);

  // Chat input state
  const [followUpMessage, setFollowUpMessage] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Track if window is expanded for dialog panel
  const [isExpanded, setIsExpanded] = useState(false);
  const prevHasDialogRef = useRef(false);

  // Resize window when dialog panel appears/disappears
  useEffect(() => {
    const hasDialog = pendingToolApproval !== null;

    if (hasDialog !== prevHasDialogRef.current) {
      prevHasDialogRef.current = hasDialog;

      const api = window.avatarOverlayAPI;
      if (api?.resizeWindow) {
        if (hasDialog) {
          // Expand to show dialog panel
          api.resizeWindow(EXPANDED_WIDTH, WINDOW_HEIGHT).then(result => {
            if (result.success) {
              setIsExpanded(true);
            }
          });
        } else {
          // Shrink back to compact
          api.resizeWindow(COMPACT_WIDTH, WINDOW_HEIGHT).then(result => {
            if (result.success) {
              setIsExpanded(false);
            }
          });
        }
      }
    }
  }, [pendingToolApproval]);

  // Handle exit
  const handleExit = useCallback(() => {
    window.avatarOverlayAPI?.exit();
  }, []);

  // Handle microphone click - only if focused
  const handleMicrophoneClick = useCallback(() => {
    if (!isFocused) {
      // Clicking should focus this window
      return;
    }

    if (recordingState === 'recording') {
      window.avatarOverlayAPI?.stopVoiceInput();
      setRecordingState('idle');
      setIsListening(false);
    } else {
      window.avatarOverlayAPI?.startVoiceInput();
      setRecordingState('recording');
      setIsListening(true);
    }
  }, [recordingState, isFocused]);

  // Handle voice toggle (header button)
  const handleVoiceToggle = useCallback(() => {
    handleMicrophoneClick();
  }, [handleMicrophoneClick]);

  // Handle minimize - close overlay and return to in-app dialog
  const handleMinimize = useCallback(() => {
    window.avatarOverlayAPI?.exit();
  }, []);

  // Handle sending a message
  const handleSendMessage = useCallback(() => {
    const message = followUpMessage.trim();
    if (!message) return;

    setLastUserMessage(message);
    window.avatarOverlayAPI?.sendMessage(message);
    setFollowUpMessage('');
    setIsProcessing(true);
    setIsLoading(true);
  }, [followUpMessage]);

  // Handle message change
  const handleMessageChange = useCallback((value: string) => {
    setFollowUpMessage(value);
  }, []);

  // Handle file select (placeholder)
  const handleFileSelect = useCallback((_event: ChangeEvent<HTMLInputElement>) => {
    // TODO: Handle file attachment via IPC
  }, []);

  // Handle attachment click
  const handleAttachmentClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  // Tool approval callbacks
  const handleApproveTool = useCallback(() => {
    if (!pendingToolApproval || !sessionId) return;
    setIsApproving(true);
    window.avatarOverlayAPI?.approveTool(
      pendingToolApproval.id,
      pendingToolApproval.tool,
      pendingToolApproval.sessionId ?? sessionId
    );
  }, [pendingToolApproval, sessionId]);

  const handleRejectTool = useCallback(() => {
    if (!pendingToolApproval || !sessionId) return;
    setIsRejecting(true);
    window.avatarOverlayAPI?.rejectTool(
      pendingToolApproval.id,
      undefined,
      pendingToolApproval.sessionId ?? sessionId
    );
  }, [pendingToolApproval, sessionId]);

  // Handle Escape key to exit overlay
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleExit();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleExit]);

  // Track focus state for mic routing
  useEffect(() => {
    const handleFocus = () => setIsFocused(true);
    const handleBlur = () => setIsFocused(false);

    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);

    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  // Initialize and listen for events
  useEffect(() => {
    const api = window.avatarOverlayAPI;
    if (!api) {
      console.error('[AvatarOverlay] API not available');
      return;
    }

    // Listen for initial state
    const unsubInit = api.onInit(state => {
      setAgentId(state.agentId);
      setSessionId(state.sessionId);
      console.log('[AvatarOverlay] Initialized:', state);
    });

    // Listen for session events
    const unsubEvents = api.onSessionEvent(event => {
      switch (event.type) {
        case 'text_delta': {
          const payload = event.payload as { delta?: string };
          if (payload.delta) {
            setStreamingText(prev => prev + payload.delta);
            setIsLoading(false);
          }
          break;
        }
        case 'thinking': {
          setIsLoading(true);
          break;
        }
        case 'tool_start': {
          setIsLoading(true);
          break;
        }
        case 'tool_complete':
        case 'tool_error': {
          break;
        }
        case 'turn_complete':
        case 'session_stop': {
          setStreamingText('');
          setIsLoading(false);
          setIsProcessing(false);
          break;
        }
        case 'session_paused': {
          const payload = event.payload as { action?: SessionPausedAction };
          if (payload.action) {
            setPendingToolApproval(payload.action);
          }
          setIsLoading(false);
          break;
        }
        case 'session_resumed': {
          setPendingToolApproval(null);
          setIsApproving(false);
          setIsRejecting(false);
          break;
        }
        case 'agent_info': {
          const payload = event.payload as { name?: string };
          if (payload.name) {
            setAgentName(payload.name);
          }
          break;
        }
        case 'audio_level': {
          const payload = event.payload as { level: number; source?: 'mic' | 'tts' };
          if (payload.source === 'mic') {
            setMicAudioLevel(payload.level || 0);
          } else {
            setAudioLevel(payload.level || 0);
          }
          break;
        }
        case 'tts_playing': {
          const payload = event.payload as { playing: boolean };
          setIsTTSPlaying(payload.playing);
          break;
        }
        case 'voice_transcription': {
          const payload = event.payload as { text: string };
          if (payload.text) {
            setVoiceTranscription(payload.text);
          }
          break;
        }
        case 'live_stream_event': {
          const stream = event.payload as LiveStream;
          if (stream?.streamId) {
            setLiveStreams(prev => {
              const existing = prev.find(s => s.streamId === stream.streamId);
              if (existing) {
                return prev.map(s => (s.streamId === stream.streamId ? { ...s, ...stream } : s));
              } else if (stream.status === 'running') {
                return [...prev, stream];
              }
              return prev;
            });
          }
          break;
        }
        case 'live_stream_snapshot': {
          const payload = event.payload as {
            snapshots?: LiveStream[] | Record<string, LiveStream>;
          };
          if (payload.snapshots) {
            const streamList = Array.isArray(payload.snapshots)
              ? payload.snapshots
              : Object.values(payload.snapshots);
            setLiveStreams(streamList.filter(s => s.status === 'running'));
          }
          break;
        }
        default:
          break;
      }
    });

    // Get initial state - retry if not ready
    const fetchInitialState = async (retries = 5) => {
      for (let i = 0; i < retries; i++) {
        const state = await api.getState();
        if (state.sessionId) {
          setAgentId(state.agentId);
          setSessionId(state.sessionId);
          setIsFocused(state.isFocused);
          console.log('[AvatarOverlay] Got state from getState:', state.sessionId);
          return;
        }
        // Wait before retry
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      console.warn('[AvatarOverlay] Failed to get initial state after retries');
    };

    void fetchInitialState();

    return () => {
      unsubInit();
      unsubEvents();
    };
  }, []);

  // Loading state
  if (!sessionId) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-slate-900/95 rounded-2xl">
        <div className="text-slate-400 text-sm">Connecting...</div>
      </div>
    );
  }

  // Get tool info for dialog panel
  const toolInfo = pendingToolApproval
    ? {
        name:
          pendingToolApproval.tool?.displayName || pendingToolApproval.tool?.name || 'Unknown Tool',
        description:
          pendingToolApproval.tool?.arguments?.x_aglit_tool_reason ||
          'Requires approval to proceed',
      }
    : null;

  return (
    <div
      ref={containerRef}
      className="w-full h-full flex flex-col overflow-hidden"
      style={{
        background:
          'linear-gradient(135deg, rgba(15, 23, 42, 0.95) 0%, rgba(30, 41, 59, 0.95) 100%)',
        borderRadius: '16px',
        border: '1px solid rgba(148, 163, 184, 0.2)',
        boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
      }}
    >
      {/* Header / Drag Region */}
      <div
        className="drag-region flex items-center justify-between px-3 py-2 border-b border-slate-700/50"
        style={{ minHeight: '36px' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <GripVertical size={14} className="text-slate-500 shrink-0" />
          <span className="text-xs font-medium text-slate-300 truncate">{agentName}</span>
          {!isFocused && <span className="text-[10px] text-slate-500 italic">(unfocused)</span>}
        </div>
        <div className="no-drag flex items-center gap-1 shrink-0">
          <button
            onClick={handleVoiceToggle}
            className={`p-1.5 rounded-lg transition-colors ${
              isListening && isFocused
                ? 'bg-green-500/20 text-green-400 hover:bg-green-500/30'
                : 'bg-red-500/20 text-red-400 hover:bg-red-500/30'
            }`}
            title={isListening ? 'Mute microphone' : 'Unmute microphone'}
          >
            {isListening && isFocused ? <Mic size={14} /> : <MicOff size={14} />}
          </button>
          <button
            onClick={handleMinimize}
            className="p-1.5 rounded-lg bg-slate-700/50 text-slate-400 hover:bg-amber-500/20 hover:text-amber-400 transition-colors"
            title="Minimize to in-app dialog"
          >
            <Minimize2 size={14} />
          </button>
          <button
            onClick={handleExit}
            className="p-1.5 rounded-lg bg-slate-700/50 text-slate-400 hover:bg-red-500/20 hover:text-red-400 transition-colors"
            title="Close overlay (Esc)"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Main Content Area - Dialog Panel (LEFT) + Avatar (RIGHT) */}
      <div className="flex-1 flex overflow-hidden">
        {/* Dialog Panel - Shows on LEFT when there's a pending approval */}
        {isExpanded && pendingToolApproval && toolInfo && (
          <div
            className="flex flex-col border-r border-slate-700/50 bg-slate-800/50 p-3"
            style={{ width: `${DIALOG_PANEL_WIDTH}px`, minWidth: `${DIALOG_PANEL_WIDTH}px` }}
          >
            <div className="text-[10px] uppercase tracking-wider text-amber-400 font-medium mb-2">
              Approval Required
            </div>
            <div className="text-xs font-medium text-slate-200 mb-1 truncate">{toolInfo.name}</div>
            <div className="text-[11px] text-slate-400 leading-relaxed flex-1 overflow-y-auto mb-3">
              {toolInfo.description}
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleApproveTool}
                disabled={isApproving || isRejecting}
                className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-green-500/20 text-green-400 hover:bg-green-500/30 disabled:opacity-50 text-xs font-medium transition-colors"
              >
                <Check size={12} />
                {isApproving ? '...' : 'Approve'}
              </button>
              <button
                onClick={handleRejectTool}
                disabled={isApproving || isRejecting}
                className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-red-500/20 text-red-400 hover:bg-red-500/30 disabled:opacity-50 text-xs font-medium transition-colors"
              >
                <XCircle size={12} />
                {isRejecting ? '...' : 'Reject'}
              </button>
            </div>
          </div>
        )}

        {/* Avatar Mode Container - RIGHT side (or full width when no dialog) */}
        <div className="flex-1 relative overflow-hidden">
          <AvatarModeContainer
            sessionId={sessionId}
            agentId={agentId ?? 'root-agent'}
            agentName={agentName}
            streamingText={streamingText}
            audioLevel={audioLevel}
            micAudioLevel={micAudioLevel}
            isRecording={isListening && isFocused}
            isProcessing={isProcessing}
            isTTSPlaying={isTTSPlaying}
            isLoading={isLoading}
            liveStreams={liveStreams}
            voiceTranscription={voiceTranscription}
            lastUserMessage={lastUserMessage}
            pendingToolApproval={null} // We handle approval in the dialog panel
            isApproving={isApproving}
            isRejecting={isRejecting}
            onApprovePendingTool={handleApproveTool}
            onRejectPendingTool={handleRejectTool}
            hasExistingMessages={true}
          />
        </div>
      </div>

      {/* Chat Input */}
      <div className="no-drag border-t border-slate-700/50 bg-slate-900/80">
        <ChatFollowUpPanel
          providerOptions={[]}
          isSending={isProcessing}
          isStreaming={isTTSPlaying}
          showUnsafeWarning={false}
          followUpMessage={followUpMessage}
          placeholder="Type a message..."
          onMessageChange={handleMessageChange}
          fileInputRef={fileInputRef}
          onFileSelect={handleFileSelect}
          onAttachmentClick={handleAttachmentClick}
          onMicrophoneClick={handleMicrophoneClick}
          recordingState={recordingState}
          audioLevel={audioLevel}
          onSendClick={handleSendMessage}
          followUpDisabled={!followUpMessage.trim() || isProcessing}
          layout="inline"
        />
      </div>
    </div>
  );
}
