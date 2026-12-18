import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
  <StrictMode>
    <h1>Hey! Agent</h1>
    <p>Your field team. Your territories. Your leads. All connected.</p>
  </StrictMode>,
);
