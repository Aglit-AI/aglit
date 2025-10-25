import React from 'react';
import ReactDOM from 'react-dom/client';

import App from './App.tsx';
import './index.css';
import { setupGlobalFetchInterceptor } from './utils/fetchWithAuth.ts';

// Setup global fetch interceptor to automatically redirect on 401 errors
setupGlobalFetchInterceptor();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
