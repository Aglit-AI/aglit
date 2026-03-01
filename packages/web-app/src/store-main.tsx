import React from 'react';
import ReactDOM from 'react-dom/client';

import StoreApp from './StoreApp';
import './i18n';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <StoreApp />
  </React.StrictMode>
);
