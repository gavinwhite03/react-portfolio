import type { NextConfig } from "next";

// Served inside the portfolio at /triple-feature (its vercel.json rewrites that path here). Also exposed to the client
// for raw URLs: see lib/basePath.ts.
const basePath = "/triple-feature";

const nextConfig: NextConfig = {
  basePath,
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  // A second dev server needs its own build folder (Next allows one dev server per folder): NEXT_DIST_DIR=.next-3001
  distDir: process.env.NEXT_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
  // The engine reads its static data files (public TMDB + MovieLens aggregates) at request time.
  outputFileTracingIncludes: {
    "/api/pool": ["./data/**/*"],
    "/api/posters": ["./data/**/*"],
  },
  images: {
    remotePatterns: [{ protocol: "https", hostname: "image.tmdb.org" }],
  },
  // The portfolio repo has its own lockfile one level up: keep this app's root (and file tracing) to this folder
  outputFileTracingRoot: __dirname,
  turbopack: {
    root: __dirname,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
