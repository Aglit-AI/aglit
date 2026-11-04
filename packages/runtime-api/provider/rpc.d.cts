export type ProviderRpcMessage = {
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: { code?: number; message: string };
};
export class ProviderRpc {
  readonly pendingCount: number;
  constructor(write: (message: ProviderRpcMessage) => void | Promise<void>);
  request(method: string, params: unknown, options: {
    timeoutMs: number;
    timeoutMessage?: string;
    onLateResult?: (value: any) => void;
    lateTimeoutMs?: number;
  }): Promise<any>;
  receive(message: ProviderRpcMessage): boolean;
  reset(error: Error): void;
}
