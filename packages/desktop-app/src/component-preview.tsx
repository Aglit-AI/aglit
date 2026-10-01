import { createRoot } from 'react-dom/client';

import './index.css';
import './component-preview.css';
import { ComponentPreview } from './component-preview/ComponentPreview';

createRoot(document.getElementById('root')!).render(<ComponentPreview />);
