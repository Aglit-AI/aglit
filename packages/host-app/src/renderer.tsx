import { createRoot } from 'react-dom/client';
import { CustomerSetupEntry } from '../../host-setup-shared/src/ui/CustomerSetupEntry';
const root = document.getElementById('root');
if (!root) throw new Error('Customer setup mount unavailable');
createRoot(root).render(<CustomerSetupEntry />);
