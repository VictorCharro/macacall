import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    // Avatares gerados (lib/avatar.ts).
    remotePatterns: [{ protocol: "https", hostname: "api.dicebear.com" }],
  },
};

export default nextConfig;
