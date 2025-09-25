/** @type {import('next').NextConfig} */
const nextConfig = {
  // Temporarily disable worker-loader to test fallback
  // webpack(config) {
  //   // Let Next handle workers written in TS via worker-loader-like behavior
  //   config.module.rules.push({
  //     test: /\.worker\.(ts|js)$/,
  //     use: [
  //       {
  //         loader: "worker-loader",
  //         options: { esModule: true },
  //       },
  //     ],
  //   });
  //   return config;
  // },
};

module.exports = nextConfig;

