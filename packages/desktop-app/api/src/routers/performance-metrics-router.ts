import { Request, Response } from 'express';
import { container } from 'tsyringe';
import { PerformanceMetricsService } from '../services/core/performance-metrics-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface PerformanceMetricsRouterDependencies {
  performanceMetrics?: PerformanceMetricsService;
}

export function createPerformanceMetricsRouter(
  deps?: PerformanceMetricsRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'performance',
  });

  const performanceMetrics =
    deps?.performanceMetrics || container.resolve(PerformanceMetricsService);

  /**
   * GET /performance/stats
   * Get all performance statistics
   */
  const getAllStatsHandler = async (_req: Request, res: Response) => {
    try {
      const stats = performanceMetrics.getAllStats();
      res.json(stats);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  };

  /**
   * GET /performance/stats/:name
   * Get statistics for a specific metric
   */
  const getStatsHandler = async (req: Request, res: Response) => {
    try {
      const { name } = req.params;
      const stats = performanceMetrics.getStats(name);
      if (!stats) {
        return res.status(404).json({ error: 'Metric not found' });
      }
      res.json(stats);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  };

  /**
   * GET /performance/memory
   * Get memory usage statistics
   */
  const getMemoryStatsHandler = async (_req: Request, res: Response) => {
    try {
      const memoryStats = performanceMetrics.getMemoryStats();
      res.json(memoryStats || {});
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  };

  /**
   * GET /performance/slow
   * Get slow operations (>100ms by default)
   */
  const getSlowOpsHandler = async (req: Request, res: Response) => {
    try {
      const threshold = parseInt(req.query.threshold as string) || 100;
      const slowOps = performanceMetrics.getSlowOperations(threshold);
      res.json(slowOps);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  };

  /**
   * GET /performance/slowest
   * Get top N slowest operations
   */
  const getSlowestOpsHandler = async (req: Request, res: Response) => {
    try {
      const limit = parseInt(req.query.limit as string) || 20;
      const slowest = performanceMetrics.getSlowestOperations(limit);
      res.json(slowest);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  };

  /**
   * GET /performance/export
   * Export all metrics for analysis
   */
  const exportMetricsHandler = async (_req: Request, res: Response) => {
    try {
      const exported = performanceMetrics.exportMetrics();
      res.json(exported);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  };

  /**
   * POST /performance/clear
   * Clear all metrics
   */
  const clearMetricsHandler = async (_req: Request, res: Response) => {
    try {
      performanceMetrics.clear();
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  };

  /**
   * POST /performance/enabled
   * Enable/disable metrics collection
   */
  const setEnabledHandler = async (req: Request, res: Response) => {
    try {
      const { enabled } = req.body;
      performanceMetrics.setEnabled(enabled);
      res.json({ enabled });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  };

  /**
   * GET /performance/stream
   * Server-Sent Events stream for real-time metrics
   */
  const streamMetricsHandler = async (req: Request, res: Response) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    const onMetric = (metric: any) => {
      res.write(`event: metric\n`);
      res.write(`data: ${JSON.stringify(metric)}\n\n`);
    };

    const onMemory = (memory: any) => {
      res.write(`event: memory\n`);
      res.write(`data: ${JSON.stringify(memory)}\n\n`);
    };

    performanceMetrics.on('metric', onMetric);
    performanceMetrics.on('memory', onMemory);

    req.on('close', () => {
      performanceMetrics.off('metric', onMetric);
      performanceMetrics.off('memory', onMemory);
    });
  };

  // Register routes
  baseRouter.registerRoutes([
    {
      path: '/stats',
      method: 'GET',
      handler: getAllStatsHandler,
    },
    {
      path: '/stats/:name',
      method: 'GET',
      handler: getStatsHandler,
    },
    {
      path: '/memory',
      method: 'GET',
      handler: getMemoryStatsHandler,
    },
    {
      path: '/slow',
      method: 'GET',
      handler: getSlowOpsHandler,
    },
    {
      path: '/slowest',
      method: 'GET',
      handler: getSlowestOpsHandler,
    },
    {
      path: '/export',
      method: 'GET',
      handler: exportMetricsHandler,
    },
    {
      path: '/clear',
      method: 'POST',
      handler: clearMetricsHandler,
    },
    {
      path: '/enabled',
      method: 'POST',
      handler: setEnabledHandler,
    },
    {
      path: '/stream',
      method: 'GET',
      handler: streamMetricsHandler,
      streaming: true,
    },
  ]);

  return baseRouter.getRouter();
}

export default createPerformanceMetricsRouter;
