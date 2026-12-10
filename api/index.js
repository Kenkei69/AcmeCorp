"use strict";

// Default Vercel serverless deployment to Sepolia when NETWORK is not explicitly configured.
if (!process.env.NETWORK && !process.env.CHAIN_ID) {
  process.env.NETWORK = "sepolia";
}

const { handleRequest } = require("../backend/server");

module.exports = (req, res) => handleRequest(req, res);
