import { DevToolsVite } from "@effect/ui-devtools/node";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, type Plugin } from "vite";

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), "FEED_"), ...process.env };
  const apiPort = Number(env.FEED_API_PORT ?? 5361);
  const webPort = Number(env.FEED_WEB_PORT ?? 5360);
  const host = env.FEED_WEB_HOST ?? "127.0.0.1";
  // localhost and IP addresses are always allowed. List extra hostnames here, comma separated.
  const allowedHosts = (env.FEED_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  const proxy = { "/api": { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true } };

  return {
    plugins: [
      tailwindcss(),
      DevToolsVite.plugin({
        overlay: { position: "BottomRight" },
        workbench: { cases: "/src/**/*.cases.ts", setup: "/src/styles/globals.css" },
      }) as unknown as Plugin,
    ],
    define: {
      __FEED_USER__: JSON.stringify(env.FEED_USER ?? ""),
      __FEED_USER_NAME__: JSON.stringify(env.FEED_USER_NAME ?? ""),
    },
    resolve: {
      dedupe: ["effect", "@effect/ui", "@effect/ui-kit", "@effect/ui-devtools"],
    },
    server: { host, port: webPort, strictPort: true, allowedHosts, proxy },
    preview: { host, port: webPort, allowedHosts, proxy },
  };
});
