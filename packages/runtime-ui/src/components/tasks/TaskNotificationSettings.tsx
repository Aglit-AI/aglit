import React from 'react';

import { Loader2, Settings } from 'lucide-react';

import { AnchoredMenu } from '../AnchoredMenu';

export type TaskNotificationSetting = {
  id: string;
  label: string;
  enabled: boolean;
};

type Props = {
  settings: TaskNotificationSetting[] | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  onOpen: () => void;
  onRetry: () => void;
  onChange: (id: string, enabled: boolean) => void;
};

export function TaskNotificationSettings({
  settings,
  loading,
  saving,
  error,
  onOpen,
  onRetry,
  onChange,
}: Props) {
  const [open, setOpen] = React.useState(false);
  const anchorRef = React.useRef<HTMLButtonElement>(null);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-label="Task notification settings"
        title="Task notification settings"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen();
          setOpen(value => !value);
        }}
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
      >
        <Settings className="h-4 w-4" aria-hidden="true" />
      </button>
      <AnchoredMenu
        isOpen={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        align="start"
        hideHeader={false}
        title="Task notifications"
        description="These preferences apply to your account across devices."
        widthClassName="w-[min(400px,calc(100vw-1.5rem))]"
        bodyClassName="p-4"
      >
        <div role="dialog" aria-label="Task notification settings" aria-busy={loading || saving}>
          {loading ? (
            <p role="status" className="flex items-center gap-2 text-sm text-neutral-600">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Loading notification settings…
            </p>
          ) : null}
          {error ? (
            <div className="mb-3 text-sm">
              <p role="alert" className="text-red-700">
                {error}
              </p>
              <button
                type="button"
                onClick={onRetry}
                disabled={loading || saving}
                className="mt-2 font-medium underline"
              >
                Retry
              </button>
            </div>
          ) : null}
          {settings ? (
            <fieldset disabled={loading || saving} className="flex flex-col gap-3">
              <legend className="sr-only">Notification preferences</legend>
              {settings.map(setting => (
                <label
                  key={setting.id}
                  className="flex cursor-pointer items-start gap-3 text-sm leading-5 text-neutral-800"
                >
                  <input
                    type="checkbox"
                    checked={setting.enabled}
                    onChange={event => onChange(setting.id, event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-neutral-950"
                  />
                  {setting.label}
                </label>
              ))}
            </fieldset>
          ) : null}
          {saving ? (
            <p role="status" className="mt-3 text-sm text-neutral-600">
              Saving…
            </p>
          ) : null}
        </div>
      </AnchoredMenu>
    </>
  );
}
