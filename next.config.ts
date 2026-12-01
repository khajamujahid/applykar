import type { NextConfig } from "next";

// M-1 security headers. Next.js App Router injects inline bootstrap scripts, so script-src keeps 'unsafe-inline'
// (no nonces yet); dev also needs 'unsafe-eval' for React Refresh. Google sign-in is a server redirect from
// /api/auth/signin/google, so form-action allows accounts.google.com. The tailored resume preview is a srcdoc
// iframe with an embedded data: font.
const dev = process.env.NODE_ENV !== "production";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""} https://vercel.live`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws: wss:" : ""} https://vercel.live wss://ws-us3.pusher.com`,
  "frame-src 'self' https://vercel.live",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com",
  "object-src 'none'",
  "worker-src 'self' blob:",
].join("; ");
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  async headers() {
    // CSP on pages only: API routes return JSON and PDFs (Chrome's PDF viewer breaks under object-src 'none').
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/((?!api/).*)", headers: [{ key: "Content-Security-Policy", value: csp }] },
    ];
  },
  serverExternalPackages: ["pg", "unpdf", "pdfjs-dist", "mammoth", "playwright-core", "@sparticuz/chromium"],
  // Background apply launches serverless Chromium: ship playwright-core's runtime files and the Chromium pack with the routes that use them.
  outputFileTracingIncludes: Object.fromEntries(
    ["/api/apply", "/api/apply/run", "/api/ai/chat", "/applications/[id]", "/applications", "/feed"].map((route) => [
      route,
      ["./node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/**/*", "./node_modules/.pnpm/@sparticuz+chromium@*/node_modules/@sparticuz/chromium/**/*"],
    ]),
  ),
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
