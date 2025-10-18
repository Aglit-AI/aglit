// VM Types - 1:1 mapping to VBoxManage CLI output

export interface AgentSecurityConfig {
  mode?: 'real-machine' | 'virtual-machine';
  vmProfileId?: string; // Reference to VM profile when mode is 'virtual-machine'
  browserProfileId?: string;
  terminalProfileId?: string;

  browserPreferences?: {
    userAgent?: string;
    viewport: { width: number; height: number };
    extensions?: string[];
  };

  terminalPreferences?: {
    shell: '/bin/bash' | '/bin/zsh' | '/bin/sh';
    workingDirectory: string;
    environmentVariables: Record<string, string>;
  };
}

// VBox VM representation from --machinereadable output
export interface VBoxVM {
  name: string;
  UUID: string;
  groups: string;
  ostype: string;
  memory: number;           // MB
  cpus: number;
  vram: number;            // Video RAM
  VMState: 'poweroff' | 'running' | 'paused' | 'saved' | 'aborted';
  SessionName: string;
  SessionType: string;
  CfgFile: string;         // VM config file path
  BootOrder1?: 'floppy' | 'dvd' | 'disk' | 'net' | 'none';
  acpi?: 'on' | 'off';
  ioapic?: 'on' | 'off';
  pae?: 'on' | 'off';
  accelerate3d?: 'on' | 'off';
  nic1?: 'none' | 'null' | 'nat' | 'bridged' | 'intnet' | 'hostonly';
  bridgeadapter1?: string;
}

export interface VMProfile {
  id: string;
  name: string;
  description?: string;
  ostype: string;           // VirtualBox OS type

  resources: {
    cpu: number;            // Number of CPU cores
    memory: number;         // Memory in MB (VBox format)
    vram: number;           // Video RAM in MB
    disk: number;           // Disk size in MB
  };

  network: {
    type: 'none' | 'nat' | 'bridged' | 'hostonly' | 'intnet';
    bridgeAdapter?: string; // For bridged networking
    natRules?: Array<{      // Port forwarding for NAT
      name: string;
      protocol: 'tcp' | 'udp';
      hostPort: number;
      guestPort: number;
    }>;
  };

  boot: {
    order: ('floppy' | 'dvd' | 'disk' | 'net' | 'none')[];
    acpi: boolean;
    ioapic: boolean;
    pae: boolean;
  };

  createdAt: string;
  updatedAt: string;
}

export interface VMInstance {
  id: string;               // VM UUID
  name: string;
  profileId: string;
  status: 'poweroff' | 'running' | 'paused' | 'saved' | 'aborted' | 'needs-creation';
  sessionName?: string;
  sessionType?: string;
  configFile: string;
  assignedAgents: string[];
  createdAt: string;
  lastStarted?: string;
}

export interface VMStatus {
  status: 'poweroff' | 'running' | 'paused' | 'saved' | 'aborted' | 'needs-creation';
  cpuUsage?: number;
  memoryUsage?: number;
  uptime?: number;
  sessionInfo?: {
    name: string;
    type: string;
  };
}

// VBoxManage command result types
export interface VBoxCommandResult {
  success: boolean;
  output: string;
  error?: string;
}

export interface VBoxSnapshot {
  name: string;
  uuid: string;
  description?: string;
  timeStamp: string;
  current: boolean;
}

export interface VBoxStorageController {
  name: string;
  type: 'ide' | 'sata' | 'scsi' | 'floppy';
  maxPortCount: number;
}

export interface VBoxMedium {
  uuid: string;
  location: string;
  format: 'VDI' | 'VMDK' | 'VHD';
  capacity: number; // MB
}
