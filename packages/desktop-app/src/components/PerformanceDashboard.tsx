import React, { useEffect, useState } from 'react';

import {
  exportPerformanceData,
  getMemoryStats,
  getPerformanceStats,
} from '../utils/performanceMonitor';

interface BackendMetrics {
  stats: Record<
    string,
    {
      count: number;
      avgDuration: number;
      maxDuration: number;
      p95: number;
    }
  >;
  memory: {
    current: {
      heapUsedMB: number;
      heapTotalMB: number;
      heapUtilization: number;
    };
  };
  slowOps: Array<{ name: string; metric: { duration: number; timestamp: number } }>;
}

export const PerformanceDashboard: React.FC = () => {
  const [frontendStats, setFrontendStats] = useState<any>(null);
  const [backendMetrics, setBackendMetrics] = useState<BackendMetrics | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [refreshInterval, setRefreshInterval] = useState(5000);

  const fetchBackendMetrics = async () => {
    try {
      const response = await fetch('http://localhost:49117/api/performance/export');
      if (response.ok) {
        const data = await response.json();
        setBackendMetrics(data);
      }
    } catch (error) {
      console.error('Failed to fetch backend metrics:', error);
    }
  };

  const refreshFrontendStats = () => {
    setFrontendStats(exportPerformanceData());
  };

  const downloadMetrics = () => {
    const data = {
      frontend: exportPerformanceData(),
      backend: backendMetrics,
      timestamp: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `performance-metrics-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    refreshFrontendStats();
    fetchBackendMetrics();
  }, []);

  useEffect(() => {
    if (autoRefresh) {
      const interval = setInterval(() => {
        refreshFrontendStats();
        fetchBackendMetrics();
      }, refreshInterval);
      return () => clearInterval(interval);
    }
  }, [autoRefresh, refreshInterval]);

  return (
    <div style={{ padding: '20px', fontFamily: 'monospace', fontSize: '12px' }}>
      <h2 style={{ marginBottom: '20px' }}>Performance Dashboard</h2>

      <div style={{ marginBottom: '20px', display: 'flex', gap: '10px', alignItems: 'center' }}>
        <button
          onClick={() => {
            refreshFrontendStats();
            fetchBackendMetrics();
          }}
        >
          Refresh
        </button>
        <button onClick={downloadMetrics}>Download Metrics</button>
        <label>
          <input
            type="checkbox"
            checked={autoRefresh}
            onChange={e => setAutoRefresh(e.target.checked)}
          />
          Auto-refresh
        </label>
        {autoRefresh && (
          <select
            value={refreshInterval}
            onChange={e => setRefreshInterval(Number(e.target.value))}
          >
            <option value={1000}>1s</option>
            <option value={5000}>5s</option>
            <option value={10000}>10s</option>
            <option value={30000}>30s</option>
          </select>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
        {/* Frontend Metrics */}
        <div>
          <h3>Frontend Performance</h3>

          {frontendStats?.memory && (
            <div
              style={{
                marginBottom: '15px',
                padding: '10px',
                background: '#f5f5f5',
                borderRadius: '4px',
              }}
            >
              <h4>Memory Usage</h4>
              <div>Used: {frontendStats.memory.current.usedMB} MB</div>
              <div>Total: {frontendStats.memory.current.totalMB} MB</div>
              <div>Utilization: {frontendStats.memory.current.utilization}</div>
              <div>
                Growth: +{frontendStats.memory.growth.usedMB} MB over{' '}
                {frontendStats.memory.growth.timespan}
              </div>
            </div>
          )}

          {frontendStats?.renderStats && (
            <div style={{ marginBottom: '15px' }}>
              <h4>Component Render Stats</h4>
              <div style={{ maxHeight: '400px', overflowY: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#e0e0e0', position: 'sticky', top: 0 }}>
                      <th style={{ padding: '5px', textAlign: 'left' }}>Component</th>
                      <th style={{ padding: '5px', textAlign: 'right' }}>Count</th>
                      <th style={{ padding: '5px', textAlign: 'right' }}>Avg (ms)</th>
                      <th style={{ padding: '5px', textAlign: 'right' }}>Max (ms)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(frontendStats.renderStats)
                      .sort(([, a]: any, [, b]: any) => b.count - a.count)
                      .map(([component, stats]: any) => (
                        <tr key={component} style={{ borderBottom: '1px solid #ddd' }}>
                          <td style={{ padding: '5px' }}>{component}</td>
                          <td style={{ padding: '5px', textAlign: 'right' }}>{stats.count}</td>
                          <td style={{ padding: '5px', textAlign: 'right' }}>{stats.avgTime}</td>
                          <td
                            style={{
                              padding: '5px',
                              textAlign: 'right',
                              color: stats.maxTime > 16 ? 'red' : 'inherit',
                            }}
                          >
                            {stats.maxTime}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Backend Metrics */}
        <div>
          <h3>Backend Performance</h3>

          {backendMetrics?.memory && (
            <div
              style={{
                marginBottom: '15px',
                padding: '10px',
                background: '#f5f5f5',
                borderRadius: '4px',
              }}
            >
              <h4>Memory Usage</h4>
              <div>Heap Used: {backendMetrics.memory.current.heapUsedMB} MB</div>
              <div>Heap Total: {backendMetrics.memory.current.heapTotalMB} MB</div>
              <div>Utilization: {backendMetrics.memory.current.heapUtilization}%</div>
            </div>
          )}

          {backendMetrics?.stats && (
            <div style={{ marginBottom: '15px' }}>
              <h4>Service Method Stats</h4>
              <div style={{ maxHeight: '400px', overflowY: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#e0e0e0', position: 'sticky', top: 0 }}>
                      <th style={{ padding: '5px', textAlign: 'left' }}>Method</th>
                      <th style={{ padding: '5px', textAlign: 'right' }}>Count</th>
                      <th style={{ padding: '5px', textAlign: 'right' }}>Avg (ms)</th>
                      <th style={{ padding: '5px', textAlign: 'right' }}>P95 (ms)</th>
                      <th style={{ padding: '5px', textAlign: 'right' }}>Max (ms)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(backendMetrics.stats)
                      .sort(([, a]: any, [, b]: any) => b.avgDuration - a.avgDuration)
                      .slice(0, 20)
                      .map(([method, stats]: any) => (
                        <tr key={method} style={{ borderBottom: '1px solid #ddd' }}>
                          <td style={{ padding: '5px', fontSize: '10px' }}>{method}</td>
                          <td style={{ padding: '5px', textAlign: 'right' }}>{stats.count}</td>
                          <td style={{ padding: '5px', textAlign: 'right' }}>
                            {stats.avgDuration.toFixed(2)}
                          </td>
                          <td style={{ padding: '5px', textAlign: 'right' }}>
                            {stats.p95.toFixed(2)}
                          </td>
                          <td
                            style={{
                              padding: '5px',
                              textAlign: 'right',
                              color: stats.maxDuration > 100 ? 'red' : 'inherit',
                            }}
                          >
                            {stats.maxDuration.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {backendMetrics?.slowOps && backendMetrics.slowOps.length > 0 && (
            <div>
              <h4>Slow Operations (&gt;100ms)</h4>
              <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#e0e0e0', position: 'sticky', top: 0 }}>
                      <th style={{ padding: '5px', textAlign: 'left' }}>Method</th>
                      <th style={{ padding: '5px', textAlign: 'right' }}>Duration (ms)</th>
                      <th style={{ padding: '5px', textAlign: 'right' }}>Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backendMetrics.slowOps.slice(0, 10).map((op, idx) => (
                      <tr key={idx} style={{ borderBottom: '1px solid #ddd' }}>
                        <td style={{ padding: '5px', fontSize: '10px' }}>{op.name}</td>
                        <td style={{ padding: '5px', textAlign: 'right', color: 'red' }}>
                          {op.metric.duration.toFixed(2)}
                        </td>
                        <td style={{ padding: '5px', textAlign: 'right', fontSize: '10px' }}>
                          {new Date(op.metric.timestamp).toLocaleTimeString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      <div
        style={{ marginTop: '20px', padding: '10px', background: '#fff3cd', borderRadius: '4px' }}
      >
        <strong>Console Access:</strong>
        <div>
          Frontend: <code>window.__performanceMonitor.export()</code>
        </div>
        <div>
          Backend: <code>GET http://localhost:49117/api/performance/export</code>
        </div>
      </div>
    </div>
  );
};
