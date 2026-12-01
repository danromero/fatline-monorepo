import { defineConfig } from "vite";

// The web app (docs/NETWORK.md, Browsers). Its files go to dist/app with their contents in their names,
// so the Worker serves them as never changing; the document and the service worker keep fixed names.
export default defineConfig({
  plugins: [
    {
      // The service worker keeps every file the app can need with no connection, so it's told their
      // names as they're built. The sign-in steps are left out: signing in needs the network anyway.
      name: "fatline-app-files",
      generateBundle(_options, bundle) {
        const files = Object.keys(bundle).filter((file) => file.startsWith("app/") && !/^app\/qr-/.test(file)).map((file) => `/${file}`).sort();
        const worker = bundle["sw.js"];
        if (worker?.type !== "chunk" || !/\[\s*["'`]__FATLINE_APP_FILES__["'`]\s*\]/.test(worker.code)) throw new Error("sw.js has no place for the app's files");
        worker.code = worker.code.replace(/\[\s*["'`]__FATLINE_APP_FILES__["'`]\s*\]/, JSON.stringify(files));
      },
    },
  ],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2023",
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: { index: "index.html", sw: "src/sw.ts" },
      output: {
        entryFileNames: (chunk) => (chunk.name === "sw" ? "sw.js" : "app/[name]-[hash].js"),
        chunkFileNames: "app/[name]-[hash].js",
        assetFileNames: "app/[name]-[hash][extname]",
      },
    },
  },
});
