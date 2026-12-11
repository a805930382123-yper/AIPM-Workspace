import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { LlmAvailabilityProvider } from './hooks/llmAvailability';
import './styles.css';
import './raw.css';
import './b04.css';
import './motion/motion.css';
import { WorkspaceMotionProvider } from './motion';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LlmAvailabilityProvider>
      <WorkspaceMotionProvider>
        <App />
      </WorkspaceMotionProvider>
    </LlmAvailabilityProvider>
  </React.StrictMode>,
);
