import { Route, BrowserRouter as Router, Routes } from 'react-router-dom';

import { AgentPage } from './pages/AgentPage';

/**
 * Store App - Agent Store (store.aglit.ai)
 *
 * Minimal app for browsing and downloading published agents.
 * Uses simplified routes without user ID prefix.
 */
function StoreApp() {
  return (
    <Router>
      <div className="h-screen flex flex-col app-background">
        <Routes>
          {/* Agent display page: /agents/:agentId */}
          <Route path="/agents/:agentId" element={<AgentPage />} />
          {/* Fallback to agent page for root with agentId */}
          <Route path="/:agentId" element={<AgentPage />} />
          {/* Home - could be a store listing page in the future */}
          <Route path="/" element={<StoreLandingPage />} />
        </Routes>
      </div>
    </Router>
  );
}

/**
 * Simple landing page for the store
 */
function StoreLandingPage() {
  return (
    <div className="bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 flex items-center justify-center px-4 flex-grow">
      <div className="text-center max-w-md">
        <div className="w-20 h-20 bg-gradient-to-br from-blue-500/20 to-cyan-500/20 rounded-2xl flex items-center justify-center mx-auto mb-6 border border-blue-400/20">
          <svg
            className="h-10 w-10 text-cyan-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"
            />
          </svg>
        </div>
        <h1 className="text-2xl font-bold text-white mb-3">Aglit AI Agent Store</h1>
        <p className="text-blue-200/70 text-sm mb-6">
          Browse and download AI agents to automate your workflows.
        </p>
        <a
          href="https://aglit.ai"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-500/10 border border-blue-400/20 text-blue-300 text-sm font-medium hover:bg-blue-500/20 hover:border-blue-400/40 transition-colors"
        >
          Learn more about Aglit AI
        </a>
      </div>
    </div>
  );
}

export default StoreApp;
