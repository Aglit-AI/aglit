import React from 'react';

import type { P1TaskReviewerConfiguration } from '@aglit-ai/types';

import { executeTool } from '../../hooks/useToolsAPI';
import { Dialog } from '../Dialog';

export function WorkspaceReviewersDialog({
  workspaceId,
  deviceId,
  agentId,
  onClose,
}: {
  workspaceId: string;
  deviceId?: string | null;
  agentId?: string | null;
  onClose: () => void;
}) {
  const [configuration, setConfiguration] = React.useState<P1TaskReviewerConfiguration>();
  const [error, setError] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    let active = true;
    void executeTool({
      toolName: 'p1_task',
      args: { action: 'get_reviewers', workspace_id: workspaceId },
      workspaceId,
      deviceId: deviceId ?? undefined,
      agentId: agentId ?? undefined,
      x_aglit_ai_tool_reason: 'Load this workspace’s reviewers',
      x_aglit_ai_risk_score: 0,
    })
      .then(result => {
        if (!active) return;
        if (!result.success || !result.data || !('configuration' in result.data)) {
          throw new Error('Could not load workspace reviewers.');
        }
        setConfiguration(result.data.configuration);
      })
      .catch(reason => {
        if (active) setError(String(reason.message ?? reason));
      });
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [workspaceId, deviceId, agentId]);

  const save = async () => {
    if (!configuration || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'set_reviewers',
          workspace_id: workspaceId,
          reviewers: configuration.reviewers,
          default_reviewer_id: configuration.defaultReviewerId,
        },
        workspaceId,
        deviceId: deviceId ?? undefined,
        agentId: agentId ?? undefined,
        x_aglit_ai_tool_reason: 'Save this workspace’s reviewers',
        x_aglit_ai_risk_score: 35,
      });
      if (!result.success || !result.data || !('configuration' in result.data)) {
        throw new Error('Could not save workspace reviewers.');
      }
      if (mounted.current) onClose();
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <Dialog
      isOpen
      onClose={() => {
        if (!saving) onClose();
      }}
      title="Workspace reviewers"
      maxWidth="lg"
      description="The default reviewer checks completion evidence. Other profiles are available to select; they do not run extra reviews."
    >
      <div className="space-y-4 p-4">
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        {!configuration && !error && <p role="status">Loading reviewers…</p>}
        {configuration && (
          <>
            <fieldset disabled={saving} className="space-y-4">
              {configuration.reviewers.map(reviewer => (
                <div
                  key={reviewer.id}
                  className="space-y-2 rounded-lg border border-neutral-200 p-3"
                >
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="default-reviewer"
                      checked={configuration.defaultReviewerId === reviewer.id}
                      onChange={() =>
                        setConfiguration({ ...configuration, defaultReviewerId: reviewer.id })
                      }
                    />
                    Default reviewer
                  </label>
                  <label className="block text-sm">
                    Name
                    <input
                      className="mt-1 w-full rounded border p-2"
                      value={reviewer.name}
                      maxLength={80}
                      onChange={event =>
                        setConfiguration({
                          ...configuration,
                          reviewers: configuration.reviewers.map(item =>
                            item.id === reviewer.id ? { ...item, name: event.target.value } : item
                          ),
                        })
                      }
                    />
                  </label>
                  <label className="block text-sm">
                    Review instructions
                    <textarea
                      className="mt-1 w-full rounded border p-2"
                      rows={3}
                      maxLength={8000}
                      value={reviewer.instructions}
                      onChange={event =>
                        setConfiguration({
                          ...configuration,
                          reviewers: configuration.reviewers.map(item =>
                            item.id === reviewer.id
                              ? { ...item, instructions: event.target.value }
                              : item
                          ),
                        })
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="text-sm underline disabled:opacity-50"
                    disabled={
                      configuration.reviewers.length === 1 ||
                      configuration.defaultReviewerId === reviewer.id
                    }
                    onClick={() =>
                      setConfiguration({
                        ...configuration,
                        reviewers: configuration.reviewers.filter(item => item.id !== reviewer.id),
                      })
                    }
                  >
                    Remove reviewer
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="rounded border px-3 py-2 text-sm disabled:opacity-50"
                disabled={configuration.reviewers.length >= 20}
                onClick={() =>
                  setConfiguration({
                    ...configuration,
                    reviewers: [
                      ...configuration.reviewers,
                      { id: crypto.randomUUID(), name: '', instructions: '' },
                    ],
                  })
                }
              >
                Create reviewer
              </button>
            </fieldset>
            <div className="flex justify-end gap-3">
              <button type="button" disabled={saving} onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="rounded bg-neutral-900 px-4 py-2 text-white disabled:opacity-50"
                disabled={saving || configuration.reviewers.some(item => !item.name.trim())}
                onClick={() => void save()}
              >
                {saving ? 'Saving…' : 'Save reviewers'}
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
