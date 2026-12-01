// The app is served under the portfolio at /triple-feature (next.config.ts `basePath`). Next prefixes its own links,
// pages and _next assets, but not raw URLs: wrap fetch() targets and public/ asset paths in withBase().
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export const withBase = (path: string) => `${BASE_PATH}${path}`;
