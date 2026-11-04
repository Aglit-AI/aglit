import { lazy, Suspense, useState } from 'react';

import { TaskProjectHeading } from '../components/tasks/TaskProjectHeading';
import { TaskTriggerSettingsView } from '../components/chat/TaskTriggerSettingsCard';
import { ChatInputPanel } from '../components/chat/shared/ChatInputPanel';

const NewTaskDialog = lazy(() =>
  import('../pages/TasksPage').then(module => ({ default: module.NewTaskDialog }))
);

export default function PageControlsPreview() {
  const [showComposer, setShowComposer] = useState(false);

  return (
    <main className="min-h-screen space-y-4 bg-slate-950 p-4 text-slate-100">
      <button
        type="button"
        className="rounded-md border border-slate-600 px-3 py-1.5 text-xs hover:bg-slate-800"
        onClick={() => setShowComposer(true)}
      >
        Show scheduled composer
      </button>
      <section aria-label="Project heading preview" className="rounded-lg bg-white p-4">
        <TaskProjectHeading name="Delivery recovery" color="#0284c7" count={3} />
      </section>
      <section aria-label="Scheduled task chat preview" className="mx-auto max-w-3xl rounded-2xl bg-white p-4">
        <div className="mb-2 min-w-0">
          <TaskTriggerSettingsView
            task={{
              name: 'Review delivery recovery',
              status: 'active',
              sequenceMessage: 'Review the delivery recovery and report the next steps.',
              nextRunAt: '2026-10-01T10:00:00-07:00',
              triggers: [{ type: 'time', frequency: 'once', timeOfDay: '10:00', timezone: 'America/Los_Angeles' }],
            }}
          />
        </div>
        <ChatInputPanel
          sessionId="preview-scheduled-task"
          showUnsafeWarning={false}
          followUpMessage=""
          placeholder="Ask a follow-up"
          onMessageChange={() => undefined}
          onSendClick={() => undefined}
          followUpDisabled
          allowAppCapture={false}
          allowCameraCapture={false}
          allowAudioCapture={false}
          allowVideoCapture={false}
          allowSketchCapture={false}
        />
      </section>
      {showComposer ? (
        <Suspense fallback={<p>Loading scheduled composer…</p>}>
          <NewTaskDialog
            open
            creating={false}
            projects={[]}
            agentName="Preview Agent"
            workspaceName="Preview Workspace"
            currentUserEmail="team@example.com"
            notificationRecipientOptions={[]}
            notificationRecipientsLoading={false}
            onClose={() => setShowComposer(false)}
            onSubmit={() => undefined}
          />
        </Suspense>
      ) : null}
    </main>
  );
}