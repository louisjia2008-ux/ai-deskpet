import { createRoot } from 'react-dom/client';

import '../motion.css';
import '../glass.css';
import './styles.css';
import { OverlayApp } from './App';

const root = document.getElementById('root');
if (root === null) {
  throw new Error('Missing overlay root element.');
}
createRoot(root).render(<OverlayApp />);
