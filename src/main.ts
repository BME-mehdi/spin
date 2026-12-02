import '@fontsource-variable/hanken-grotesk';
import '@fontsource/spectral/400.css';
import '@fontsource/spectral/400-italic.css';
import 'katex/dist/katex.min.css';
import './ui/style.css';
import { startApp } from './ui/app';

void startApp(document.getElementById('stage') as HTMLCanvasElement);
