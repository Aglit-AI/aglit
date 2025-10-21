/**
 * Virtual Machine Settings Component
 *
 * Allows users to launch Aglit in a virtual machine.
 * When launched, the host app closes and Aglit runs in an isolated UTM VM.
 */

import api from '@/hooks/api';
import { Monitor } from 'lucide-react';
import { useState } from 'react';

type VMRunTarget = 'mac' | 'windows' | 'linux';

export function VMSettings() {
  const [isLaunching, setIsLaunching] = useState(false);
  const [selectedOS, setSelectedOS] = useState<VMRunTarget>('mac');

  const osLabels: Record<VMRunTarget, string> = {
    mac: 'macOS',
    windows: 'Windows',
    linux: 'Linux',
  };

  const osDescriptions: Record<VMRunTarget, string> = {
    mac: 'Creates a lightweight macOS VM using Recovery (~500MB download). Requires an Apple Silicon Mac with virtualization allowed under System Settings → Privacy & Security → Developer Tools.',
    windows: "Launches or guides you through creating a Windows VM in UTM. Use installation media that matches your Mac's architecture and choose 'Virtualize → Windows' on Apple Silicon or 'Emulate → PC' on Intel Macs.",
    linux: "Launches or guides you through creating a Linux VM in UTM. Use an ISO matching your Mac's architecture and choose 'Virtualize → Linux' on Apple Silicon or 'Emulate → Other → Linux' on Intel Macs.",
  };

  const handleLaunch = async () => {
    try {
      setIsLaunching(true);
      const targetLabel = osLabels[selectedOS];
      console.log(`Launching Aglit in ${targetLabel} VM...`);

      // Launch VM (opens UTM for manual creation if needed)
      const response = await api.call<{
        success: boolean;
        needsSetup?: boolean;
        instructions?: string[];
        osType?: VMRunTarget;
        message: string;
        sharedFolderPath?: string;
        data: {
          vmId?: string;
          vmName?: string;
          status: string;
          sharedFolderPath?: string;
        };
      }>({
        method: 'POST',
        path: '/vms/launch',
        body: { osType: selectedOS },
      });

      if (response.needsSetup) {
        const responseTarget = response.osType && osLabels[response.osType]
          ? response.osType
          : selectedOS;
        const setupLabel = osLabels[responseTarget];
        const sharedPath = response.sharedFolderPath || response.data?.sharedFolderPath;
        const instructions = response.instructions?.length
          ? `\n\nNext steps:\n${response.instructions.map(step => ` - ${step}`).join('\n')}`
          : '';
        const sharedPathNote = sharedPath
          ? `\n\nAglit builds are available at:\n - Host: ${sharedPath}\n - VM: ~/aglit-ai`
          : '';

        alert(
          `${setupLabel} VM setup required\n\n${response.message}${instructions}${sharedPathNote}`
        );
        setIsLaunching(false);
        return;
      }

      if (response.success) {
        console.log(`${targetLabel} VM launched successfully:`, response.data);
        if (response.sharedFolderPath || response.data?.sharedFolderPath) {
          console.log(
            'Aglit builds shared with VM at host path:',
            response.sharedFolderPath || response.data?.sharedFolderPath
          );
        }

        // Close this app
        if (window.electronAPI) {
          await window.electronAPI.quit();
        } else {
          // For web version, just show a message
          const sharedPath = response.sharedFolderPath || response.data?.sharedFolderPath;
          const sharedPathNote = sharedPath
            ? `\n\nAglit builds are available at:\n - Host: ${sharedPath}\n - VM: ~/aglit-ai`
            : '';
          alert(`${targetLabel} VM launched successfully! Please close this window manually.${sharedPathNote}`);
          setIsLaunching(false);
        }
      } else {
        throw new Error(response.message || 'Failed to launch VM');
      }
    } catch (error: any) {
      console.error('Failed to launch VM:', error);
      alert(`Failed to launch VM: ${error.message}`);
      setIsLaunching(false);
    }
  };

  return (
    <>
      <div className="flex items-center gap-2 mb-3">
        <Monitor size={16} className="text-blue-300" />
        <h4 className="text-md font-medium text-blue-100">Virtual Machine</h4>
      </div>
      <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30">
        <div className="flex items-start justify-between mb-2">
          <div>
            <p className="text-sm font-medium text-blue-100">Run in VM</p>
            <p className="text-[11px] text-blue-100/50">
              Choose the guest OS to launch inside an isolated virtual machine. We recommend doing this both for safety and to ensure that the AI doesn't interfere with your workflow.
            </p>
          </div>
          <button
            onClick={handleLaunch}
            disabled={isLaunching}
            className="px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-700 disabled:bg-blue-500 disabled:opacity-70 text-white rounded-md transition-colors"
          >
            {isLaunching ? 'Launching...' : 'Launch'}
          </button>
        </div>
        <div className="mb-3">
          <label className="block text-[11px] font-medium text-blue-100/80 mb-1">
            Operating system
          </label>
          <select
            value={selectedOS}
            onChange={event => setSelectedOS(event.target.value as VMRunTarget)}
            disabled={isLaunching}
            className="w-full rounded-md border border-blue-400/30 bg-slate-900/50 px-2 py-1.5 text-xs text-blue-100 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <option value="mac">macOS (Apple Silicon)</option>
            <option value="windows">Windows</option>
            <option value="linux">Linux</option>
          </select>
        </div>
        <p className="text-xs text-blue-100/60">{osDescriptions[selectedOS]}</p>
      </div>
    </>
  );
}
