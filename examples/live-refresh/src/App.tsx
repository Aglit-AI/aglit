import { useState } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import EditorPage from './EditorPage';

export default function App() {
  const [sessionNote, setSessionNote] = useState('');
  return (
    <BrowserRouter>
      <main>
        <h1>Live refresh scaffold</h1>
        <label>Session note <input value={sessionNote} onChange={event => setSessionNote(event.target.value)} /></label>
        <nav><Link to="/">Editor</Link>{' | '}<Link to="/about">About</Link></nav>
        <Routes>
          <Route path="/" element={<EditorPage />} />
          <Route path="/about" element={<p>Return to the editor to distinguish navigation unmounts from HMR.</p>} />
        </Routes>
      </main>
    </BrowserRouter>
  );
}
