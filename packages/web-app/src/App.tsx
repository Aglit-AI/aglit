import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import { HomePage } from './pages/HomePage';
import SubscriptionSuccessPage from './pages/SubscriptionSuccessPage';
import SubscriptionCancelledPage from './pages/SubscriptionCancelledPage';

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