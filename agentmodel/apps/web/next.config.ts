import type { NextConfig } from "next";
import path from "node:path";

// Rewrites are baked at `next build` time.
// Desktop prepare sets CLIENT_MODE=1 and must always proxy :8787 (Electron main).
// Web .env.local may use 8788 so local `pnpm dev` does not fight the desktop editor.
const editorPort =
  process.env.SKILLAGENT_CLIENT_MODE === "1" ||
  process.env.CLIENT_MODE === "1"
    ? "8787"
    : process.env.IMG2THINGJS_EDITOR_PORT || "8787";
const editorOrigin = `http://127.0.0.1:${editorPort}`;

const nextConfig: NextConfig = {
  transpilePackages: ["@agent/runtime"],
  serverExternalPackages: ["openai", "yaml"],
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, "../../"),
  // Keep /img2-editor/ trailing slash so relative ES modules resolve under the proxy prefix
  skipTrailingSlashRedirect: true,
  // Worker images may lag runtime types; don't block production bundles on TS drift.
  typescript: { ignoreBuildErrors: true },
  eslint: { ignoreDuringBuilds: true },
  // 关掉左下角 Next.js Dev Indicator（黑底 N），避免 OPC/演示界面干扰
  devIndicators: false,
  // Father accept 会带 draft 参考图 base64；默认 10MB 截断 →「scheduler 签名无效」来回排队
  experimental: {
    middlewareClientMaxBodySize: "100mb",
    serverActions: {
      bodySizeLimit: "100mb",
    },
  },
  // 防 HMR 打断长 SSE：Next dev 不监听这些路径
  // (Python 写 PNG / 落盘 .json 触发的 fs 变化会重编译 app/, 掐断正在跑的 /api/chat)
  webpack: (config) => {
    if (config.watchOptions) {
      config.watchOptions = {
        ...config.watchOptions,
        ignored: [
          "**/node_modules/**",
          "**/.next/**",
          "**/workspace/**",
          "**/assets/**",
          "**/*.png",
          "**/*.jpg",
          "**/*.jpeg",
          "**/*.webp",
          "**/*.gif",
          "**/forge/**",
        ],
      };
    }
    return config;
  },
  async rewrites() {
    // Same-origin facade: browser only talks to :3000; Python editor stays on loopback.
    return [
      {
        source: "/img2-editor",
        destination: `${editorOrigin}/`,
      },
      {
        source: "/img2-editor/:path*",
        destination: `${editorOrigin}/:path*`,
      },
      // Editor uses root-absolute /vendor /case /api/* inside the iframe
      {
        source: "/vendor/:path*",
        destination: `${editorOrigin}/vendor/:path*`,
      },
      {
        source: "/case/:path*",
        destination: `${editorOrigin}/case/:path*`,
      },
      {
        source: "/api/handoff",
        destination: `${editorOrigin}/api/handoff`,
      },
      {
        source: "/api/scene",
        destination: `${editorOrigin}/api/scene`,
      },
      {
        source: "/api/meta",
        destination: `${editorOrigin}/api/meta`,
      },
      {
        source: "/api/agent-run",
        destination: `${editorOrigin}/api/agent-run`,
      },
    ];
  },
};

export default nextConfig;
