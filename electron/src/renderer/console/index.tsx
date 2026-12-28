import { createRoot } from 'react-dom/client';

import '../motion.css';
import '../glass.css';
import './app.css';
import { ConsoleApp } from './App';
import './design.css';
import './sky-glass.css';
import './controls.css';

const root = document.getElementById('root');
if (root === null) {
  throw new Error('Missing renderer root element.');
}
createRoot(root).render(<ConsoleApp />);
