import { useEffect } from 'react';
import { Route, BrowserRouter as Router, Routes, useLocation } from 'react-router-dom';

import { AgentPage } from './pages/AgentPage';
import { HomePage } from './pages/HomePage';
import { PrivacyPolicyPage } from './pages/PrivacyPolicyPage';
import RemoteChatPage from './pages/RemoteChatPage';
import SubscriptionCancelledPage from './pages/SubscriptionCancelledPage';
import SubscriptionSuccessPage from './pages/SubscriptionSuccessPage';
import { TermsOfServicePage } from './pages/TermsOfServicePage';
import { initAnalytics, trackPageView } from './utils/analytics';

function AnalyticsListener() {
  const location = useLocation();

  useEffect(() => {
    if (!initAnalytics()) {
      return;
    }
    trackPageView(`${location.pathname}${location.search}`);
  }, [location]);

  return null;
}

// Main application component
// Serves both aglit.ai (landing) and app.aglit.ai (authenticated app)
// Domain separation is for OAuth cookie security only
function App() {
  return (
    <Router>
      <AnalyticsListener />
      <div className="min-h-screen app-background">
        <Routes>
          {/* Landing page routes (aglit.ai) */}
          <Route path="/" element={<HomePage />} />
          <Route path="/oauth/callback/*" element={<HomePage />} />
          <Route path="/auth/apple/callback" element={<HomePage />} />
          <Route path="/subscription-success" element={<SubscriptionSuccessPage />} />
          <Route path="/subscription-cancelled" element={<SubscriptionCancelledPage />} />
          <Route path="/agents/:agentId/chats" element={<RemoteChatPage />} />
          <Route path="/agents/:agentId/chats/:sessionId" element={<RemoteChatPage />} />
          <Route path="/remote-access/user" element={<RemoteChatPage />} />
          <Route path="/remote-access/public" element={<RemoteChatPage />} />
          <Route path="/privacy" element={<PrivacyPolicyPage />} />
          <Route path="/terms" element={<TermsOfServicePage />} />
          {/* Public agent display page (shareable) */}
          <Route path="/users/:userId/agents/:agentId" element={<AgentPage />} />
        </Routes>
      </div>
    </Router>
  );
}

export default App;
