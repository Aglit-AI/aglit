/**
 * Virtual Machine Settings Component
 *
 * Allows users to launch Aglit in a virtual machine.
 * When launched, the host app closes and Aglit runs in an isolated UTM VM.
 */

import { useState } from 'react';
import { Monitor } from 'lucide-react';
import api from '@/hooks/api';

export function VMSettings() {
  const [isLaunching, setIsLaunching] = useState(false);

  const handleLaunch = async () => {
    try {
      setIsLaunching(true);
      console.log('Launching Aglit in VM...');

      // Launch VM (opens UTM for manual creation if needed)
      const response = await api.call<{
        success: boolean;
        needsSetup?: boolean;
        instructions?: string[];
        message: string;
        data: {
          vmId: string;
          vmName: string;
          status: string;
        };
      }>({
        method: 'POST',
        path: '/vms/launch',
      });

      if (response.needsSetup) {
        // Show manual creation instructions
        const instructions = response.instructions?.join('\n• ') || '';
        alert(
          `Create macOS VM in UTM\n\n` +
          `IMPORTANT: Select "Virtualize" (NOT Emulate) to use ARM64 on M1.\n\n` +
          `Steps:\n• ${instructions}`
        );
        setIsLaunching(false);
        return;
      }

      if (response.success) {
        console.log('VM launched successfully:', response.data);

        // Close this app
        if (window.electronAPI) {
          await window.electronAPI.quit();
        } else {
          // For web version, just show a message
          alert('VM launched successfully! Please close this window manually.');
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
        <div className="flex items-start justify-between mb-1">
          <p className="text-sm font-medium text-blue-100">Run in VM</p>
          <button
            onClick={handleLaunch}
            disabled={isLaunching}
            className="px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-md transition-colors"
          >
            {isLaunching ? 'Launching...' : 'Launch in VM'}
          </button>
        </div>
        <p className="text-xs text-blue-100/60">
          Aglit will run in a VM and control resources in that VM. The app will close on this app.
        </p>
      </div>
    </>
  );
}
