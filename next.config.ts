import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  webpack(config) {
    // Add rule for .worker.ts files
    config.module.rules.push({
      test: /\.worker\.ts$/,
      use: { loader: "worker-loader" },
    });

    return config;
  },
};

export default nextConfig;

