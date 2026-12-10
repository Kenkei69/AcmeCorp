"use strict";

const url = require("url");

// Default Vercel serverless deployment to Sepolia when NETWORK is not explicitly configured.
if (!process.env.NETWORK && !process.env.CHAIN_ID) {
  process.env.NETWORK = "sepolia";
}

const { handleRequest } = require("../backend/server");

module.exports = (req, res) => {
  // Restore original pathname when Vercel rewrites /(.*) -> /api/index.js?__path=/$1
  const parsed = url.parse(req.url || "/", true);
  if (parsed.query && parsed.query.__path !== undefined) {
    const rawPath = String(parsed.query.__path || "/");
    const cleanPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    const remainingParams = new URLSearchParams();
    for (const [k, v] of Object.entries(parsed.query)) {
      if (k === "__path") continue;
      if (Array.isArray(v)) {
        for (const item of v) remainingParams.append(k, item);
      } else if (v !== undefined) {
        remainingParams.append(k, String(v));
      }
    }
    const qs = remainingParams.toString();
    req.url = qs ? `${cleanPath}?${qs}` : cleanPath;
  }
  return handleRequest(req, res);
};
