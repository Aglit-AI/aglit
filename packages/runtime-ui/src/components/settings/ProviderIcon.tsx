import { Bot, Network } from 'lucide-react';
import { customerProviderImages } from '../../../../host-setup-shared/src/ui/customerProviderImages';

export function ProviderIcon({ provider }: { provider: string }) {
  if (provider === 'model-proxy') return <Network aria-hidden="true" className="h-4 w-4" />;
  const image = customerProviderImages[provider as keyof typeof customerProviderImages];
  return image ? <img src={image} alt="" className="h-4 w-4 shrink-0 object-contain" />
    : <Bot aria-hidden="true" className="h-4 w-4" />;
}
