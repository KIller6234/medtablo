import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { formatMinutes } from '@medtablo/shared';

function App() {
  return <h1>MedTablo player {formatMinutes(0)}</h1>;
}

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
