import { Route, BrowserRouter as Router, Routes } from 'react-router-dom';

import { HomePage } from './pages/HomePage';
import SubscriptionCancelledPage from './pages/SubscriptionCancelledPage';
import SubscriptionSuccessPage from './pages/SubscriptionSuccessPage';

// Main application component
function App() {
  return (
    <Router>
      <div className="min-h-screen app-background">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/subscription-success" element={<SubscriptionSuccessPage />} />
          <Route path="/subscription-cancelled" element={<SubscriptionCancelledPage />} />
        </Routes>
      </div>
    </Router>
  );
}

export default App;
