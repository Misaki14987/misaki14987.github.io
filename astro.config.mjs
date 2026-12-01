// @ts-check
import { defineConfig } from 'astro/config';
import rehypeKatex from 'rehype-katex';
import remarkMath from 'remark-math';

// https://astro.build/config
export default defineConfig({
  site: 'https://blog.yodelist.icu',
  vite: {
    build: {
      assetsInlineLimit: (filePath) => /\.woff2?$/.test(filePath) ? false : undefined,
    },
  },
  image: {
    layout: 'constrained',
    breakpoints: [640, 960, 1440],
  },
  markdown: {
    remarkPlugins: [remarkMath],
    rehypePlugins: [rehypeKatex],
  },
});
