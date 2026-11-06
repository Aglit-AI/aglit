# Performance Profiling Guide

This document describes the comprehensive performance profiling system built into the Aglit AI desktop app.

## Overview

The profiling system consists of two main components:

1. **Backend Performance Metrics** - Tracks API/service method execution times, memory usage, and identifies bottlenecks
2. **Frontend Performance Monitoring** - Tracks React component render performance, memory usage, and state updates

## Active Investigation Tasks

### TASK-PERF-CHAT-INPUT-LAG

- Status: Open
- Priority: P1
- Scope: Intermittent freezes while typing in chat input (desktop/public chat)
- Tracking added: `chat_input_lag_detected` analytics event in `ChatInputPanel`, sampled when input latency exceeds 120ms (15s cooldown)
- Next steps:
  1. Correlate lag events with session state (`is_streaming`) and message length.
  2. Compare lag frequency across desktop and public chat surfaces.
  3. Profile around `PastedContentInput` updates during high stream activity to identify main-thread blockers.

## Quick Start

### Enable Performance Monitoring

**Development Mode:**
Performance monitoring is enabled by default in development.

**Production Mode:**
Set environment variable to enable in production:
```bash
VITE_ENABLE_PERFORMANCE_MONITORING=true pnpm run build
```

### Access Performance Data

**Frontend Console Access:**
```javascript
// Get all performance stats
window.__performanceMonitor.export()

// View render stats
window.__performanceMonitor.logStats()

// Get memory stats
window.__performanceMonitor.getMemory()

// Reset all stats
window.__performanceMonitor.reset()

// Take manual memory snapshot
window.__performanceMonitor.takeMemorySnapshot()
```

**Backend API Access:**
```bash
# Get all backend metrics
curl http://localhost:49217/api/performance/export

# Get backend memory stats
curl http://localhost:49217/api/performance/memory

# Get slow operations (>100ms)
curl http://localhost:49217/api/performance/slow

# Get top 20 slowest operations
curl http://localhost:49217/api/performance/slowest?limit=20

# Stream real-time metrics (SSE)
curl http://localhost:49217/api/performance/stream
```

## Frontend Performance Monitoring

### Using Performance Hooks

```typescript
import {
  usePerformanceMonitor,
  useStateUpdateMonitor
} from '../utils/performanceMonitor';

function MyComponent() {
  // Track render count and time
  usePerformanceMonitor('MyComponent');

  // Track specific state updates
  const [data, setData] = useState([]);
  useStateUpdateMonitor('MyComponent', 'data');

  return <div>...</div>;
}
```

### Performance Dashboard Component

Add the `PerformanceDashboard` component to your app:

```typescript
import { PerformanceDashboard } from './components/PerformanceDashboard';

function App() {
  return (
    <>
      {/* Your app components */}
      <PerformanceDashboard />
    </>
  );
}
```

The dashboard shows:
- Frontend component render stats
- Frontend memory usage and growth
- Backend service method performance
- Backend memory usage
- Slow operations (>100ms)
- Auto-refresh capability
- Export metrics to JSON

### Configuration

Customize warning thresholds via environment variables:

```bash
# Warn on renders slower than 50ms (default: 16ms)
VITE_PERFORMANCE_WARN_MS=50
```

## Backend Performance Metrics

### Using the PerformanceMetricsService

The `PerformanceMetricsService` is automatically injected and available to all services.

#### Method 1: Manual Timing

```typescript
import { PerformanceMetricsService } from './core/performance-metrics-service';

@injectable()
class MyService {
  constructor(
    @inject(PerformanceMetricsService) private performanceMetrics?: PerformanceMetricsService
  ) {}

  async myMethod() {
    return this.performanceMetrics?.time(
      'MyService.myMethod',
      async () => {
        // Your method implementation
        return result;
      },
      { userId: 'user123' } // Optional metadata
    ) ?? this.myMethodImplementation();
  }
}
```

#### Method 2: Using Decorators (Future)

```typescript
import { TimedMethod } from './core/performance-metrics-service';

class MyService {
  @TimedMethod('MyService.expensiveOperation')
  async expensiveOperation() {
    // Method automatically timed
  }
}
```

### Example: Instrumented ChatHistoryService

See `packages/desktop-app/api/src/services/chat/chat-history-service.ts` for a complete example of service instrumentation.

```typescript
async getRecentConversations(query: SessionHistoryQuery = {}): Promise<SessionHistoryResponse> {
  return this.performanceMetrics?.time(
    'ChatHistoryService.getRecentConversations',
    async () => this._getRecentConversationsImpl(query),
    { employeeId: query.employeeId, limit: query.limit }
  ) ?? this._getRecentConversationsImpl(query);
}
```

### Automatic Warnings

The backend service automatically logs warnings for operations slower than 100ms:

```
[Performance] Slow operation: ChatHistoryService.getRecentConversations took 245.32ms
```

## Performance Metrics API

### API Endpoints

All endpoints are available at `http://localhost:49217/api/performance/*`

#### GET /stats
Returns all performance statistics for all instrumented methods.

**Response:**
```json
{
  "ChatHistoryService.getRecentConversations": {
    "count": 45,
    "totalDuration": 3456.78,
    "avgDuration": 76.82,
    "minDuration": 12.34,
    "maxDuration": 245.32,
    "p50": 65.43,
    "p95": 198.76,
    "p99": 234.56,
    "lastCalled": 1699564823000
  }
}
```

#### GET /memory
Returns memory usage statistics and growth metrics.

**Response:**
```json
{
  "current": {
    "heapUsedMB": 145.67,
    "heapTotalMB": 256.00,
    "heapUtilization": 56.90,
    "rssMB": 389.23
  },
  "growth": {
    "heapGrowthMB": 23.45,
    "timespanMinutes": 15.32,
    "growthRateMBPerHour": 91.82
  }
}
```

#### GET /slow?threshold=100
Returns operations exceeding the threshold (default: 100ms).

**Response:**
```json
[
  {
    "name": "ChatHistoryService.getRecentConversations",
    "metric": {
      "duration": 245.32,
      "timestamp": 1699564823000,
      "metadata": { "employeeId": "agent-123", "limit": 20 }
    }
  }
]
```

#### GET /slowest?limit=20
Returns the top N slowest operations.

#### GET /export
Returns comprehensive metrics export including stats, memory, and slow operations.

#### GET /stream
Server-Sent Events stream for real-time metrics monitoring.

**Example:**
```javascript
const eventSource = new EventSource('http://localhost:49217/api/performance/stream');

eventSource.addEventListener('metric', (event) => {
  const metric = JSON.parse(event.data);
  console.log('New metric:', metric);
});

eventSource.addEventListener('memory', (event) => {
  const memory = JSON.parse(event.data);
  console.log('Memory snapshot:', memory);
});
```

#### POST /clear
Clears all collected metrics.

#### POST /enabled
Enable or disable metrics collection.

**Request:**
```json
{ "enabled": true }
```

## Analyzing Performance Issues

### Step 1: Identify Bottlenecks

**Frontend:**
```javascript
// Get components with most renders
const stats = window.__performanceMonitor.getStats();
const sorted = Object.entries(stats).sort((a, b) => b[1].count - a[1].count);
console.table(sorted.slice(0, 10));

// Check for slow renders
const slow = Object.entries(stats).filter(([_, s]) => s.avgTime > 16);
console.table(slow);
```

**Backend:**
```bash
# Get slowest operations
curl http://localhost:49217/api/performance/slowest?limit=10 | jq

# Get operations slower than 50ms
curl "http://localhost:49217/api/performance/slow?threshold=50" | jq
```

### Step 2: Monitor Memory Growth

**Frontend:**
```javascript
// Check memory growth over time
window.__performanceMonitor.getMemory()
```

**Backend:**
```bash
curl http://localhost:49217/api/performance/memory | jq
```

Look for:
- High heap utilization (>80%)
- Rapid growth rate (>50 MB/hour may indicate leak)

### Step 3: Export for Analysis

**Export all metrics:**
```javascript
// Frontend + Backend combined
const data = {
  frontend: window.__performanceMonitor.export(),
  backend: await fetch('http://localhost:49217/api/performance/export').then(r => r.json()),
  timestamp: new Date().toISOString()
};

// Download as JSON
const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
const url = URL.createObjectURL(blob);
const a = document.createElement('a');
a.href = url;
a.download = `performance-${Date.now()}.json`;
a.click();
```

## Instrumenting New Code

### Adding Backend Instrumentation

1. Inject `PerformanceMetricsService` in the constructor:
```typescript
constructor(
  @inject(PerformanceMetricsService) private performanceMetrics?: PerformanceMetricsService
) {}
```

2. Wrap performance-critical methods:
```typescript
async criticalMethod(param: string) {
  return this.performanceMetrics?.time(
    'MyService.criticalMethod',
    async () => this._criticalMethodImpl(param),
    { param }
  ) ?? this._criticalMethodImpl(param);
}

private async _criticalMethodImpl(param: string) {
  // Implementation
}
```

### Adding Frontend Instrumentation

1. Add performance monitoring to components:
```typescript
import { usePerformanceMonitor } from '../utils/performanceMonitor';

function MyComponent() {
  usePerformanceMonitor('MyComponent');
  // Component implementation
}
```

2. Track state updates:
```typescript
import { useStateUpdateMonitor } from '../utils/performanceMonitor';

function MyComponent() {
  const [data, setData] = useState([]);
  useStateUpdateMonitor('MyComponent', 'data');
  // Component implementation
}
```

## Best Practices

1. **Instrument Critical Paths**: Focus on frequently-called methods and user-facing operations
2. **Include Metadata**: Add relevant context (userId, itemCount, etc.) to help diagnose issues
3. **Monitor in Production**: Enable in production for real-world performance data
4. **Set Baselines**: Establish performance baselines and alert on regressions
5. **Regular Reviews**: Export and review metrics weekly to catch performance degradation early
6. **Memory Profiling**: Monitor memory growth to catch leaks before they become critical

## Troubleshooting

### Performance monitoring not working

1. Check if enabled:
```javascript
// Frontend
console.log(window.__performanceMonitor.enabled);

// Backend
curl http://localhost:49217/api/performance/export
```

2. Enable in production:
```bash
VITE_ENABLE_PERFORMANCE_MONITORING=true pnpm run build
```

### No backend metrics showing

1. Ensure `PerformanceMetricsService` is registered in DI container (should be automatic)
2. Verify service is instrumented with performance timing
3. Check network requests are reaching the backend

### Memory snapshots not available

The `performance.memory` API is only available in Chromium-based browsers with specific flags enabled. This is expected and doesn't affect other metrics.

## Performance Targets

### Frontend
- Component render time: <16ms (60fps)
- State update latency: <50ms
- Memory growth: <50MB/hour

### Backend
- API response time P95: <200ms
- Service method P99: <500ms
- Memory growth: <100MB/hour

## Related Files

- Backend Service: `packages/desktop-app/api/src/services/core/performance-metrics-service.ts`
- Backend Router: `packages/desktop-app/api/src/routers/performance-metrics-router.ts`
- Frontend Monitoring: `packages/desktop-app/src/utils/performanceMonitor.ts`
- Dashboard Component: `packages/desktop-app/src/components/PerformanceDashboard.tsx`
- Example Instrumentation: `packages/desktop-app/api/src/services/chat/chat-history-service.ts`
