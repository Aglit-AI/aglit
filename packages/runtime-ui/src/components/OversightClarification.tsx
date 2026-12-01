import { TaskReassignForm } from './tasks/TaskReassignForm';
import { NotificationActions } from './notifications/NotificationActions';
import type { NativeUserInputAnswers, SessionPausedAction } from '@aglit-ai/types';
import { useRef, useState } from 'react';
import { glassButtonClass, glassFieldClass, glassSecondaryClass } from './glass/LiquidGlass';
import { clearCardDraft, notificationComposerClass, notificationComposerProps, readComposerAttachments, useCardDraft } from './notifications/ChatScreenStage';
import type { OversightItem } from './approvalOversightModel';
import { ChatInputPanel } from './chat/shared/ChatInputPanel';
import { RuntimeAPI } from '../api/runtime-api';
import { useAttachmentStorageKey } from '../stores/attachmentStore';
import { submitNativeInputAnswer } from './chat/nativeUserInputReply';
import { NativeUserInputQuestion, NativeUserInputTakeover } from './chat/NativeUserInputResource';
import { SuggestedReplyChip } from './chat/shared/SuggestedReplyChip';
import { useTaskMoreActions } from './notifications/TaskMoreActions';
import { InputOptions } from './chat/NativeUserInputCard';

export function OversightClarification({ row, action, onBusyChange, onAnswered, onSkip, onSend }: {
  row: Extract<OversightItem, { kind: 'clarification' }>;
  action: SessionPausedAction;
  onBusyChange: (value: boolean) => void;
  onAnswered: () => void;
  onSkip?: () => void;
  /** Sends behind the next card instead of waiting here. */
  onSend?: (task: () => Promise<void>) => void;
}) {
  const more = useTaskMoreActions({ row, disabled: false, onResolved: () => { setSent(true); onAnswered(); } });
  const [busy, setBusy] = useState(false);
  const draftKey = `clarify:${row.sessionId}`;
  const [answer, setAnswer] = useCardDraft(draftKey);
  const [previousAnswers, setPreviousAnswers] = useState<NativeUserInputAnswers>({});
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const inFlight = useRef(false);
  const attachmentKey = useAttachmentStorageKey(`notification-${row.sessionId}`, row.deviceId);
  /** Answers the question, or (when files are attached) sends a chat message, as the chat does. */
  const submit = async (work: () => Promise<void>) => {
    if (!action || inFlight.current) return;
    if (onSend) {
      if (action.employeeId !== row.employeeId || action.sessionId !== row.sessionId) {
        setError('The question no longer belongs to this chat.');
        return;
      }
      onSend(async () => { await work(); clearCardDraft(draftKey); });
      return;
    }
    inFlight.current = true;
    setBusy(true);
    onBusyChange(true);
    setError('');
    try {
      if (action.employeeId !== row.employeeId || action.sessionId !== row.sessionId) {
        throw new Error('The question no longer belongs to this chat.');
      }
      await work();
      setPreviousAnswers({});
      setAnswer('');
      setSent(true);
      onAnswered();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to send the answer.');
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  };
  const questions = action.userInputRequest?.questions ?? [];
  const questionIndex = Object.keys(previousAnswers).length;
  const question = questions[questionIndex];
  const lastQuestion = questionIndex === questions.length - 1;
  const options = (question?.options ?? []).map(option => ({
    ...option, shown: option.label.replace(/\s*\(recommended\)\s*$/i, ''),
  }));
  const submitReply = async (text: string) => {
    const reply = (options.find(option => option.shown === text)?.label ?? text).trim();
    if (!question || inFlight.current) return;
    const files = question.isSecret ? null : await readComposerAttachments(attachmentKey);
    if (files?.attachments.length) {
      const { employeeId, sessionId } = row;
      void submit(async () => {
        files.clear();
        const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
        const result = await client.sendMessage(reply, employeeId, sessionId, {
          deviceId: row.deviceId ?? null, clientMessageId: crypto.randomUUID(), attachments: files.attachments,
        });
        if (!result.success || result.sessionId !== sessionId) throw new Error('The answer could not be confirmed.');
      });
      return;
    }
    if (!reply) return;
    const answers = { ...previousAnswers, [question.id]: { answers: [reply] } };
    if (lastQuestion) {
      void submit(() => submitNativeInputAnswer(action, answers, row.deviceId ?? null).then(() => undefined));
    } else {
      setPreviousAnswers(answers);
      setAnswer('');
    }
  };
  if (sent) return null;
  if (!question) return null;
  const suggestions = !question.isSecret && options.length > 0;
  const resourceScope = { employeeId: row.employeeId, sessionId: row.sessionId, deviceId: row.deviceId ?? undefined };
  return <div className="space-y-3">
      {questions.length > 1 && <p className="text-xs text-[var(--aglit-color-secondary)]">Question {questionIndex + 1} of {questions.length}</p>}
      <p className="whitespace-pre-wrap break-words text-sm font-semibold leading-snug text-[var(--aglit-color-text)]"><NativeUserInputQuestion text={question.question} scope={resourceScope} /></p>
      {action.approvalResource && <div data-swipe-ignore><NativeUserInputTakeover resource={action.approvalResource} scope={resourceScope} /></div>}
    <NotificationActions>
    <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      void submitReply(answer);
    }}>
      {question.isSecret ? <label className="block">
        <span className="sr-only">Private answer</span>
        <input type="password" autoComplete="off" value={answer} disabled={busy}
          onChange={event => setAnswer(event.target.value)} placeholder="Private answer, then Enter"
          className={glassFieldClass} />
      </label> : null}
      {onSkip && <button type="button" disabled={busy} onClick={onSkip} className={`${glassButtonClass} ${glassSecondaryClass}`}>Skip</button>}
    </form>
    {!question.isSecret && <div data-swipe-ignore className={notificationComposerClass}><ChatInputPanel {...notificationComposerProps} sessionId={row.sessionId}
        taskReassignment={<TaskReassignForm inline scope={{ deviceId: row.deviceId, employeeId: row.employeeId, sessionId: row.sessionId }} taskId={row.taskId} />}
      attachmentStorageKey={attachmentKey} followUpMessage={answer} onMessageChange={setAnswer}
      onSendClick={override => void submitReply(override ?? answer)}
      followUpDisabled={busy} isLoadingOverride={busy}
      placeholder={options.length ? 'Or write an answer…' : lastQuestion ? 'Answer…' : 'Answer, then next question…'} /></div>}
    {/* Under the input: the suggested answers on one scrolling line, and Task Actions for
        the task (the same menu an approval card has beside Details). */}
    <div data-swipe-ignore className="flex items-center gap-3">
      <div role="group" aria-label="Answer options" className="min-w-0 flex-1">
        {suggestions && <InputOptions>
          {options.map(option => <SuggestedReplyChip key={option.label} label={option.shown} title={option.description} disabled={busy} onClick={() => void submitReply(option.shown)} />)}
        </InputOptions>}
      </div>
      <div className="shrink-0">{more.trigger}</div>
    </div>
    {more.panel}
    {error && <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{error}</p>}
    </NotificationActions>
  </div>;
}
