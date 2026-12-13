// Build identifier reported by the health endpoints. This placeholder is
// overwritten in dist/ by scripts/write-build-info.mjs during the Vercel build,
// where no APP_VERSION environment variable is available at runtime.
export const BUILD_VERSION: string = 'dev';
