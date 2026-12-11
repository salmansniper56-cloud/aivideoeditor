import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Auto-edit uploads, frames and renders live here; don't watch them.
    watch: { ignored: ['**/.autoedit-data/**', '**/.framecut-learning/**'] },
    proxy: {
      // Admin agent (npm run admin) — must come before the general /api rule.
      "/api/admin": "http://127.0.0.1:3002",
      "/api": "http://127.0.0.1:3001",
    },
  },
});
