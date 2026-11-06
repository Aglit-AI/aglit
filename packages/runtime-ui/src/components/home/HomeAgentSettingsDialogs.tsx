import { useEffect, useState } from 'react';

import { useUpdateAgent } from '../../hooks/useAgents';
import { useToast } from '../../hooks/useToast';
import type { Agent } from '../../stores/agentStore';
import { resolveManagedAgentSource } from '../../utils/aglitWorkspace';
import { Dialog } from '../Dialog';

interface HomeAgentSettingsDialogsProps {
  agent: Agent;
  isOpen: boolean;
  onClose: () => void;
}

export function HomeAgentSettingsDialogs({ agent, isOpen, onClose }: HomeAgentSettingsDialogsProps) {
  const updateAgent = useUpdateAgent();
  const toast = useToast();
  const [name, setName] = useState(agent.name ?? '');
  const [systemPrompt, setSystemPrompt] = useState(agent.systemPrompt ?? '');
  const readOnly = Boolean(resolveManagedAgentSource(agent)) || (agent.categories?.includes('System') ?? false);

  useEffect(() => {
    setName(agent.name ?? '');
    setSystemPrompt(agent.systemPrompt ?? '');
  }, [agent.id, agent.name, agent.systemPrompt, isOpen]);

  const save = async () => {
    if (readOnly || updateAgent.isPending) return;
    if (!name.trim()) {
      toast.error('Name is required.');
      return;
    }
    try {
      await updateAgent.mutateAsync({ employeeId: agent.id, updates: { name: name.trim(), systemPrompt } });
      toast.success('Employee settings updated.');
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to update employee settings.');
    }
  };

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Employee settings" maxWidth="lg">
      <div className="space-y-4">
        <label className="block text-sm text-slate-200">
          Name
          <input value={name} onChange={event => setName(event.target.value)} disabled={readOnly}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 p-2" />
        </label>
        <label className="block text-sm text-slate-200">
          System prompt
          <textarea value={systemPrompt} onChange={event => setSystemPrompt(event.target.value)} disabled={readOnly}
            rows={10} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 p-2" />
        </label>
        {readOnly ? <p className="text-sm text-slate-400">Managed employee settings are read only.</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-700 px-3 py-2">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={readOnly || updateAgent.isPending}
            className="rounded-lg bg-sky-600 px-3 py-2 disabled:opacity-50">Save</button>
        </div>
      </div>
    </Dialog>
  );
}
