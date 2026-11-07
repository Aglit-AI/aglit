import { useState } from 'react';

export default function EditorPage() {
  const [draft, setDraft] = useState('');
  const [count, setCount] = useState(0);
  return (
    <section>
      <h2>Edit this heading while the page stays open</h2>
      <label>Page draft <textarea value={draft} onChange={event => setDraft(event.target.value)} /></label>
      <button onClick={() => setCount(value => value + 1)}>Count: {count}</button>
    </section>
  );
}
