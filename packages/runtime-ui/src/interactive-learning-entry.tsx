import ReactDOM from 'react-dom/client';

import { InteractiveLearningApp } from './components/learning/InteractiveLearningApp';
import './index.css';

if (typeof window !== 'undefined') {
  (window as { __AGLIT_WINDOW_ROLE__?: string }).__AGLIT_WINDOW_ROLE__ = 'interactive-learning';
}

const root = ReactDOM.createRoot(document.getElementById('root')!);

root.render(<InteractiveLearningApp />);
