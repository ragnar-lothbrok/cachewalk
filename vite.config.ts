import { cpSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
  // Relative base so the build works both at a domain root and under /cachewalk/ on GitHub Pages.
  base: "./",
  plugins: [
    {
      // The docs pages are plain files with no build step. They are served next to the app, under docs/.
      name: "copy-docs",
      apply: "build",
      closeBundle() {
        cpSync("docs", "dist/docs", { recursive: true });
      },
    },
  ],
});
