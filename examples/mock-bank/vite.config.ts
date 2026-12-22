import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // The kit's sources would otherwise bring their own copies from ui/node_modules:
  // two React contexts, and a provider the blocks cannot see. With one copy, a
  // block that needs a newer package fails the build instead of the page.
  resolve: { dedupe: ["react", "react-dom", "@tanstack/react-query", "@venlyfinance/react", "@venlyfinance/sdk"] },
  server: {
    port: 4310,
    // The app imports the ui kit straight from ../../ui/registry – the
    // copy-owned files, used in place.
    fs: { allow: [".", "../../ui"] },
  },
});
