import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Exclude pdf-parse and pdfjs-dist from Turbopack bundling.
  // They use a web worker that can't be inlined — Node.js must load them
  // directly from node_modules at runtime.
  serverExternalPackages: ["pdf-parse"],
};

export default nextConfig;
