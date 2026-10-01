import { inject, singleton } from 'tsyringe';
import { ComputerMetricsService } from '../core/computer-metrics-service';
import {
  evaluateProviderDispatchResourcePressure,
  type ProviderDispatchResourceGuardDecision,
} from './resource-pressure';
export * from './resource-pressure';

@singleton()
export class ProviderDispatchResourceGuard {
  constructor(
    @inject(ComputerMetricsService)
    private readonly computerMetricsService: ComputerMetricsService
  ) {}

  evaluate(): ProviderDispatchResourceGuardDecision {
    return evaluateProviderDispatchResourcePressure(this.computerMetricsService.getMetrics());
  }
}
