import { defineConfig } from 'vite';

// Two pages: the simulation (index.html) and the lecture that embeds it (lecture.html).
export default defineConfig({
  build: { rolldownOptions: { input: { main: 'index.html', lecture: 'lecture.html' } } },
});
