import React from 'react';
import { Cpu, HardDrive, Monitor } from 'lucide-react';
import { typography } from '../../../../components/layouts';

interface VMProfile {
  id: string;
  name: string;
  isProfile: boolean;
  resources?: {
    cpu: number;
    memory: number;
    vram?: number;
    disk?: number;
  };
}

interface ResourcesTabProps {
  item: VMProfile;
}

function formatMemory(mb: number) {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)}GB`;
  }
  return `${mb}MB`;
}

function formatDisk(mb: number) {
  if (mb >= 1024 * 1024) {
    return `${(mb / (1024 * 1024)).toFixed(1)}TB`;
  }
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)}GB`;
  }
  return `${mb}MB`;
}

export function ResourcesTab({ item }: ResourcesTabProps) {
  if (!item.resources) {
    return (
      <div className={typography.container}>
        <div className={typography.emptyState.container}>
          <Cpu className={typography.emptyState.icon} />
          <h3 className={typography.emptyState.title}>
            No Resource Information
          </h3>
          <p className={typography.emptyState.description}>
            Resource configuration is not available for this {item.isProfile ? 'profile' : 'instance'}.
          </p>
        </div>
      </div>
    );
  }

  const resources = item.resources;

  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <h3 className={typography.sectionHeader}>
            <Cpu size={20} className="text-purple-500" />
            Resource Configuration
          </h3>
          <div className={typography.infoBox.neutral}>
            <div className="space-y-4">

            {/* CPU Configuration */}
            <div className={typography.cardBordered}>
              <div className="flex items-center gap-4">
                <div className="p-3 rounded-lg bg-purple-100 dark:bg-purple-900/30">
                  <Cpu className="w-6 h-6 text-purple-600 dark:text-purple-400" />
                </div>
                <div className="flex-1">
                  <div className={typography.fieldValueEmphasized}>
                    CPU Cores
                  </div>
                  <div className={typography.small}>
                    Processing power allocation
                  </div>
                </div>
                <div className="text-right">
                  <div className={typography.largeValue}>
                    {resources.cpu}
                  </div>
                  <div className={typography.small}>
                    {resources.cpu === 1 ? 'core' : 'cores'}
                  </div>
                </div>
              </div>
            </div>

            {/* Memory Configuration */}
            <div className={typography.cardBordered}>
              <div className="flex items-center gap-4">
                <div className="p-3 rounded-lg bg-blue-100 dark:bg-blue-900/30">
                  <Monitor className="w-6 h-6 text-blue-600 dark:text-blue-400" />
                </div>
                <div className="flex-1">
                  <div className={typography.fieldValueEmphasized}>
                    System Memory (RAM)
                  </div>
                  <div className={typography.small}>
                    Main memory allocation
                  </div>
                </div>
                <div className="text-right">
                  <div className={typography.largeValue}>
                    {formatMemory(resources.memory)}
                  </div>
                  <div className={typography.small}>
                    {resources.memory}MB
                  </div>
                </div>
              </div>
            </div>

            {/* Video Memory Configuration */}
            {resources.vram && (
              <div className={typography.cardBordered}>
                <div className="flex items-center gap-4">
                  <div className="p-3 rounded-lg bg-green-100 dark:bg-green-900/30">
                    <Monitor className="w-6 h-6 text-green-600 dark:text-green-400" />
                  </div>
                  <div className="flex-1">
                    <div className={typography.fieldValueEmphasized}>
                      Video Memory (VRAM)
                    </div>
                    <div className={typography.small}>
                      Graphics memory allocation
                    </div>
                  </div>
                  <div className="text-right">
                    <div className={typography.largeValue}>
                      {formatMemory(resources.vram)}
                    </div>
                    <div className={typography.small}>
                      {resources.vram}MB
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Disk Storage Configuration */}
            {resources.disk && (
              <div className={typography.cardBordered}>
                <div className="flex items-center gap-4">
                  <div className="p-3 rounded-lg bg-orange-100 dark:bg-orange-900/30">
                    <HardDrive className="w-6 h-6 text-orange-600 dark:text-orange-400" />
                  </div>
                  <div className="flex-1">
                    <div className={typography.fieldValueEmphasized}>
                      Disk Storage
                    </div>
                    <div className={typography.small}>
                      Virtual disk capacity
                    </div>
                  </div>
                  <div className="text-right">
                    <div className={typography.largeValue}>
                      {formatDisk(resources.disk)}
                    </div>
                    <div className={typography.small}>
                      {resources.disk}MB
                    </div>
                  </div>
                </div>
              </div>
            )}

            </div>
          </div>
        </div>

        <div>
          <h3 className={typography.subsectionHeader}>
            Resource Guidelines
          </h3>
          <div className={typography.infoBox.blue}>
            <div className={typography.infoText.blue}>
              <div className="space-y-2">
              <p>
                <strong>CPU Cores:</strong> More cores allow for better multitasking and parallel processing.
                Most applications run well with 2-4 cores.
              </p>
              <p>
                <strong>Memory (RAM):</strong> More memory allows running larger applications and better performance.
                Minimum 1GB for basic use, 4GB+ recommended for development.
              </p>
              {resources.vram && (
                <p>
                  <strong>Video Memory:</strong> Required for graphics-intensive applications and GUI environments.
                  64MB minimum, 256MB+ for smooth desktop experience.
                </p>
              )}
              {resources.disk && (
                <p>
                  <strong>Disk Storage:</strong> Virtual disk space for the operating system and applications.
                  Ensure adequate space for your intended use case.
                </p>
              )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}