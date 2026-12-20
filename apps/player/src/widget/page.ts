// Entry of widget.html.
import './widget.css';
import { startWidgetPage } from './page-core.js';

const root = document.getElementById('widget');
if (root) void startWidgetPage(window, root);
