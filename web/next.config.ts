import type { NextConfig } from "next";

// Every screen in ShotListed is private and per-user, so the app opts out of
// Cache Components and renders on request. `standalone` builds the small server the Docker image runs.
const nextConfig: NextConfig = {
  output: "standalone",
  // The bundled prompts and migrations live outside src/ and are read at runtime.
  outputFileTracingIncludes: { "/**": ["./drizzle/**/*"] },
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
