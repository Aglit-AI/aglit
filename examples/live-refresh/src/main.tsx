import { createRoot } from 'react-dom/client';
import App from './App';

// Bootstrap once. Editable components export their own Fast Refresh boundaries.
createRoot(document.getElementById('root')!).render(<App />);
