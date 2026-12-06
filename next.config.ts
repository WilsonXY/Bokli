import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "export",
  distDir: "out",
  // Lint runs once in CI (`npm run lint`).
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
