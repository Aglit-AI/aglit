import { type CSSProperties, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  normalizeParticipantEmail,
  normalizeParticipantEmails,
  participantDisplayName,
} from '@aglit-ai/types';
import { Bot, Copy, Plus, Settings, Trash2, UserPlus, X } from 'lucide-react';

import { buildRemoteAccessViewPath } from '../../../config/api';
import { executeTool } from '../../../hooks/useToolsAPI';
import { type MiniChatDescriptor, useWebChatDockStore } from '../../../stores/webChatDockStore';
import { participantsFromSession } from '../../../utils/sessionParticipants';
import { AgentMemoryDialog } from '../dialog/AgentMemoryDialog';

type MiniChatSettingsPopoverProps = {
  chat: MiniChatDescriptor;
  isMini: boolean;
  buttonClassName: string;
  iconClassName: string;
};

const inviteUrlForChat = (chat: MiniChatDescriptor): string => {
  if (typeof window === 'undefined') {
    return '';
  }
  if (chat.deviceId && chat.workspaceId) {
    const path = buildRemoteAccessViewPath(chat.deviceId, chat.workspaceId, {
      page: 'chat',
      sessionId: chat.sessionId,
    });
    return new URL(path, window.location.origin).toString();
  }
  return window.location.href;
};

export function MiniChatSettingsPopover({
  chat,
  isMini,
  buttonClassName,
  iconClassName,
}: MiniChatSettingsPopoverProps) {
  const updateChat = useWebChatDockStore(state => state.updateChat);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({ visibility: 'hidden' });
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [agentSettingsOpen, setAgentSettingsOpen] = useState(false);
  const inviteUrl = useMemo(() => inviteUrlForChat(chat), [chat]);
  const agentName = useMemo(
    () =>
      chat.participants.find(participant => participant.id === chat.agentId)?.name?.trim() ||
      chat.title.trim() ||
      'Assistant',
    [chat.agentId, chat.participants, chat.title]
  );
  const invitedEmails = useMemo(
    () =>
      chat.participants
        .map(participant => normalizeParticipantEmail(participant.id))
        .filter(Boolean),
    [chat.participants]
  );

  useLayoutEffect(() => {
    if (!open) {
      setEmail('');
      setError(null);
      setCopied(false);
      setPanelStyle({ visibility: 'hidden' });
      return;
    }

    const positionPanel = () => {
      const buttonRect = buttonRef.current?.getBoundingClientRect();
      const panelRect = panelRef.current?.getBoundingClientRect();
      if (!buttonRect || !panelRect) {
        return;
      }

      const viewportPadding = 8;
      const gap = 6;
      const maxLeft = Math.max(
        viewportPadding,
        window.innerWidth - panelRect.width - viewportPadding
      );
      const left = Math.min(Math.max(viewportPadding, buttonRect.right - panelRect.width), maxLeft);
      const spaceAbove = buttonRect.top - viewportPadding;
      const spaceBelow = window.innerHeight - buttonRect.bottom - viewportPadding;
      const openAbove = isMini || (spaceBelow < panelRect.height + gap && spaceAbove > spaceBelow);
      const preferredTop = openAbove
        ? buttonRect.top - panelRect.height - gap
        : buttonRect.bottom + gap;
      const maxTop = Math.max(
        viewportPadding,
        window.innerHeight - panelRect.height - viewportPadding
      );

      setPanelStyle({
        left: Math.round(left),
        top: Math.round(Math.min(Math.max(viewportPadding, preferredTop), maxTop)),
      });
    };

    positionPanel();
    const resizeObserver = new ResizeObserver(positionPanel);
    if (panelRef.current) {
      resizeObserver.observe(panelRef.current);
    }
    window.addEventListener('resize', positionPanel);
    window.addEventListener('scroll', positionPanel, true);

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', positionPanel);
      window.removeEventListener('scroll', positionPanel, true);
    };
  }, [isMini, open]);

  const persistParticipants = (participantEmails: string[]) => {
    updateChat(chat.sessionId, {
      participants: participantsFromSession({
        agentId: chat.agentId,
        agentName: chat.participants.find(participant => participant.id === chat.agentId)?.name,
        agentImageUrl: chat.participants.find(participant => participant.id === chat.agentId)
          ?.imageUrl,
        sessionContext: { participantEmails },
        existing: chat.participants,
      }),
    });
  };

  const grantEmailAccess = async (nextEmail: string) => {
    const configResult = await executeTool({
      toolName: 'p1_chat',
      args: { action: 'get_config', agent_id: chat.agentId },
      agentId: chat.agentId,
      x_aglit_ai_tool_reason: 'UI: Load chat access before inviting a participant',
    });
    if (!configResult.success || !configResult.data) {
      return;
    }
    const data = configResult.data as {
      allowedEmailPatterns?: unknown;
      authMode?: unknown;
    };
    const current = Array.isArray(data.allowedEmailPatterns)
      ? data.allowedEmailPatterns
          .filter((value): value is string => typeof value === 'string')
          .map(value => value.trim().toLowerCase())
          .filter(Boolean)
      : [];
    if (current.includes(nextEmail)) {
      return;
    }
    if (current.length === 0 && data.authMode !== 'email') {
      return;
    }
    await executeTool({
      toolName: 'p1_chat',
      args: {
        action: 'update_config',
        agent_id: chat.agentId,
        auth_mode: 'email',
        require_api_key: false,
        allowed_email_patterns: [...current, nextEmail],
      },
      agentId: chat.agentId,
      x_aglit_ai_tool_reason: 'UI: Allow invited email to open this chat',
    });
  };

  const handleAdd = async () => {
    const nextEmail = normalizeParticipantEmail(email);
    if (!nextEmail) {
      setError('Enter a valid email address.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await executeTool({
        toolName: 'p1_chat',
        args: {
          action: 'add_participant',
          session_id: chat.sessionId,
          agent_id: chat.agentId,
          email: nextEmail,
        },
        agentId: chat.agentId,
        x_aglit_ai_tool_reason: 'UI: Invite chat participant',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to add participant');
      }
      const data = result.data as { participant_emails?: unknown };
      persistParticipants(normalizeParticipantEmails(data.participant_emails ?? [nextEmail]));
      await grantEmailAccess(nextEmail).catch(() => undefined);
      setEmail('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Failed to add participant');
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (participantEmail: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await executeTool({
        toolName: 'p1_chat',
        args: {
          action: 'remove_participant',
          session_id: chat.sessionId,
          agent_id: chat.agentId,
          email: participantEmail,
        },
        agentId: chat.agentId,
        x_aglit_ai_tool_reason: 'UI: Remove chat participant',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to remove participant');
      }
      const data = result.data as { participant_emails?: unknown };
      persistParticipants(normalizeParticipantEmails(data.participant_emails));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Failed to remove participant');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyLink = async () => {
    if (!inviteUrl) {
      return;
    }
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setError('Could not copy the invite link.');
    }
  };

  return (
    <>
      <div className="relative">
        <button
          ref={buttonRef}
          type="button"
          onClick={() => setOpen(current => !current)}
          className={buttonClassName}
          aria-label="Chat settings"
          aria-expanded={open}
          title="Chat settings"
        >
          <Settings className={iconClassName} aria-hidden="true" />
        </button>
        {open
          ? createPortal(
              <div
                ref={panelRef}
                className={`fixed z-[2147483646] flex flex-col overflow-hidden rounded-lg border border-neutral-200 bg-white text-neutral-950 shadow-[0_16px_40px_rgba(15,23,42,0.18)] ${
                  isMini ? 'w-[260px]' : 'w-[300px]'
                }`}
                style={panelStyle}
                role="dialog"
                aria-label="Chat participants"
              >
                <div className="flex items-center justify-between border-b border-neutral-200 px-3 py-2">
                  <div className="flex items-center gap-1.5 text-sm font-semibold">
                    <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    Participants
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className={buttonClassName}
                    aria-label="Close settings"
                  >
                    <X className={iconClassName} aria-hidden="true" />
                  </button>
                </div>
                <div className="space-y-2 px-3 py-2">
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setAgentSettingsOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-md border border-neutral-200 bg-neutral-50 px-2.5 py-2 text-left transition hover:border-neutral-300 hover:bg-neutral-100"
                  >
                    <Bot className="h-4 w-4 shrink-0 text-neutral-600" aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold text-neutral-950">
                        Agent settings
                      </span>
                      <span className="block truncate text-[10px] text-neutral-500">
                        System prompt, approvals, passwords, equipment, access
                      </span>
                    </span>
                  </button>
                  <p className="text-[11px] leading-snug text-neutral-500">
                    Invite people by email so they can open and reply in this same chat.
                  </p>
                  <div className="flex gap-1.5">
                    <input
                      type="email"
                      value={email}
                      onChange={event => setEmail(event.target.value)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void handleAdd();
                        }
                      }}
                      placeholder="allen@aglit.ai"
                      className="h-8 min-w-0 flex-1 rounded-md border border-neutral-200 bg-neutral-50 px-2 text-xs text-neutral-950 outline-none focus:border-neutral-400"
                      disabled={busy}
                    />
                    <button
                      type="button"
                      onClick={() => void handleAdd()}
                      disabled={busy}
                      className="inline-flex h-8 items-center gap-1 rounded-md bg-neutral-950 px-2 text-[11px] font-semibold text-white disabled:opacity-60"
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      Add
                    </button>
                  </div>
                  {error ? <div className="text-[11px] text-rose-600">{error}</div> : null}
                  <div className="max-h-32 space-y-1 overflow-y-auto">
                    {invitedEmails.length === 0 ? (
                      <div className="text-[11px] text-neutral-400">No invited emails yet.</div>
                    ) : (
                      invitedEmails.map(participantEmail => (
                        <div
                          key={participantEmail}
                          className="flex items-center justify-between gap-2 rounded-md bg-neutral-50 px-2 py-1"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-neutral-950">
                              {participantDisplayName(participantEmail)}
                            </div>
                            <div className="truncate text-[10px] text-neutral-500">
                              {participantEmail}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRemove(participantEmail)}
                            disabled={busy}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-200 hover:text-neutral-950"
                            aria-label={`Remove ${participantEmail}`}
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyLink()}
                    className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-neutral-200 text-[11px] font-semibold text-neutral-700 hover:bg-neutral-50"
                  >
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    {copied ? 'Link copied' : 'Copy chat link'}
                  </button>
                </div>
              </div>,
              document.body
            )
          : null}
      </div>
      <AgentMemoryDialog
        isOpen={agentSettingsOpen}
        onClose={() => setAgentSettingsOpen(false)}
        agentId={chat.agentId}
        agentName={agentName}
      />
    </>
  );
}
