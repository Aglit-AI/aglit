import { Route, BrowserRouter as Router, Routes } from 'react-router-dom';

import { HomePage } from './pages/HomePage';
import { PublicAgentsPage } from './pages/PublicAgentsPage';
import { PublicChatsPage } from './pages/PublicChatsPage';
import SubscriptionCancelledPage from './pages/SubscriptionCancelledPage';
import SubscriptionSuccessPage from './pages/SubscriptionSuccessPage';

// Main application component
// Serves both aglit.ai (landing) and app.aglit.ai (authenticated app)
// Domain separation is for OAuth cookie security only
function App() {
  return (
    <Router>
      <div className="min-h-screen app-background">
        <Routes>
          {/* Landing page routes (aglit.ai) */}
          <Route path="/" element={<HomePage />} />
          <Route path="/subscription-success" element={<SubscriptionSuccessPage />} />
          <Route path="/subscription-cancelled" element={<SubscriptionCancelledPage />} />

          {/* Authenticated app routes (app.aglit.ai) */}
          <Route path="/agents" element={<PublicAgentsPage />} />
          <Route path="/chats" element={<PublicChatsPage />} />
        </Routes>
      </div>
    </Router>
  );
}

export default App;
