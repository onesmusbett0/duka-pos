import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  server: {
    // In development the functions run on Vercel, so the same /api paths the
    // built app uses are proxied there. Nothing in src/ knows the difference.
    proxy: {
      "/api": {
        target: process.env.DUKA_API ?? "https://duka-pos-eight.vercel.app",
        changeOrigin: true,
      },
    },
  },
});
