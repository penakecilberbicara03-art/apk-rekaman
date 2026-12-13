import './index.css';
import { initStudio } from './studio.js';

const rootEl = document.getElementById('root');
if (rootEl) {
  initStudio(rootEl);
}
