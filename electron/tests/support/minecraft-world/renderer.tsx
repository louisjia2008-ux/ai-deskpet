import { createRoot } from 'react-dom/client';
import { MinecraftWorldPanel } from '../../../src/renderer/console/MinecraftWorldPanel';
import '../../../src/renderer/motion.css';
import '../../../src/renderer/glass.css';
import '../../../src/renderer/console/app.css';
import '../../../src/renderer/console/sky-glass.css';

// Only layout belongs to this fixture. All feature markup and surface tokens come from production.
createRoot(document.getElementById('root')!).render(<div className="app-shell" data-theme="light" data-macos-material="false"
  style={{ display: 'block', overflow: 'auto', padding: 24, boxSizing: 'border-box' }}>
  <p className="muted">编造的测试世界 · 页面流程验收</p>
  <MinecraftWorldPanel />
</div>);
