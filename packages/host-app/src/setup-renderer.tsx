import { createRoot } from 'react-dom/client';
import { CustomerSetupEntry } from '../../host-setup-shared/src/ui/CustomerSetupEntry';

const root = document.getElementById('root');
if (!root) throw new Error('Native setup root unavailable');
createRoot(root).render(<CustomerSetupEntry embedded={root.dataset.accountSettings==='true'} automaticStart={root.dataset.vmStartPaused !== 'true'} accountsOnly={root.dataset.accountSettings==='true'} />);
