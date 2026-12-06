import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The repository keeps one .env at its root; VITE_ variables are read from there.
// base "./" lets the static build be hosted under any path.
export default defineConfig({
  plugins: [react()],
  envDir: "..",
  base: "./",
  build: { outDir: "dist", target: "es2022", sourcemap: true, chunkSizeWarningLimit: 800 },
});
