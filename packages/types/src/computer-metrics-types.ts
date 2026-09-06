export type ComputerMetricsSource = 'electron-app' | 'node-process';

export interface ComputerMetricsSystemUsage {
  cpuPercent: number | null;
  cpuCoreCount: number | null;
  saturatedCpuCoreCount: number | null;
  cpuCorePercents: number[] | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
  memoryPercent: number | null;
  diskUsedBytes: number | null;
  diskTotalBytes: number | null;
  diskPercent: number | null;
}

export interface ComputerMetricsAglitUsage {
  cpuPercent: number | null;
  memoryUsedBytes: number | null;
  memoryHeapUsedBytes: number | null;
  memoryHeapTotalBytes: number | null;
  diskUsedBytes: number | null;
  processCount: number | null;
  source: ComputerMetricsSource;
  /** Occupied inbound TCP connections on the stable supervisor port. */
  socketsOpen?: number | null;
  /** server.maxConnections for the stable supervisor listener. */
  socketsMax?: number | null;
  /** socketsOpen / socketsMax as a percent. */
  socketsPercent?: number | null;
  /** Occupied outbound proxy sockets from supervisor to the active generation. */
  proxySocketsOpen?: number | null;
  /** http.Agent maxSockets for supervisor → generation proxy. */
  proxySocketsMax?: number | null;
  /** proxySocketsOpen / proxySocketsMax as a percent. */
  proxySocketsPercent?: number | null;
}

export interface ComputerMetricsSnapshot {
  capturedAt: string;
  system: ComputerMetricsSystemUsage;
  aglit: ComputerMetricsAglitUsage;
}

export interface ComputerMetricsHttpResponse extends ComputerMetricsSnapshot {
  success: boolean;
}

export interface ComputerMetricsToolResult extends ComputerMetricsSnapshot {
  action: 'computer_metrics';
  success: boolean;
}
