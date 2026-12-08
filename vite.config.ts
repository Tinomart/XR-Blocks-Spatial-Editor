import {defineConfig} from 'vite';

export default defineConfig({
  // Relative base ensures built assets work identically on both GitHub Pages
  // subpaths (https://<user>.github.io/<repo>/) and custom domains.
  base: './',
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
  preview: {
    port: 3000,
    host: '0.0.0.0',
  },
});
