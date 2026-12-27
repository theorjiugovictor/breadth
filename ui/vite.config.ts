import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** elkjs references Node's `web-worker` package; alias it to browser globalThis.Worker so no bare import leaks into the bundle. */
function browserWebWorkerShim(): Plugin {
  const virtualId = "\0virtual:web-worker";
  return {
    name: "browser-web-worker-shim",
    resolveId(id) {
      if (id === "web-worker") return virtualId;
    },
    load(id) {
      if (id === virtualId) return "export default globalThis.Worker;";
    },
  };
}

// `--mode pages` builds the hosted demo (GitHub Pages) into ../site-dist/app.
export default defineConfig(({ mode }) => ({
  plugins: [browserWebWorkerShim(), react()],
  base: "./",
  // the in-browser repo scanner runs in a module worker (tree-sitter loads lazily)
  worker: { format: "es" },
  build: {
    outDir: mode === "pages" ? "../site-dist/app" : "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ["react", "react-dom", "@xyflow/react", "elkjs"],
          // Vite's import parser gives up on the main chunk when this is folded into it ("Parse error @:1:1").
          validator: ["ajv/dist/2020.js"],
        },
      },
    },
  },
  define: {
    __BREADTH_PAGES__: JSON.stringify(mode === "pages"),
  },
  server: { port: 5173 },
}));
