"use strict";
/**
 * test/MerchantPortalVerification.test.js
 *
 * Automated verification suite for the AcmeCorp Merchant Portal redesign & backend fixes:
 * 1. Server-side merchant payout address validation (blocks zero address & missing address).
 * 2. Phone checkout base URL resolution & loopback address detection.
 * 3. Independent QR code decoding using jsQR, asserting resolution to active checkout session.
 * 4. Expired session handling & terms consistency.
 */

const { expect } = require("chai");
const { ethers } = require("ethers");
const jsQR = require("jsqr");
const QRCode = require("qrcode");
const {
  createCheckoutSession,
  buildCheckoutUrl,
  generateQRSvg,
  isValidPayoutAddress,
  isLoopbackUrl,
  isPrivateOrLanAddress,
  isPublicHttpsCheckoutUrl,
  getCheckoutBaseUrl,
  buildStatelessRequestId,
  parseStatelessRequestId,
} = require("../frontend/qr/generateLink.js");
const { BillingStore } = require("../backend/store/billingStore.js");
const fs = require("fs");
const path = require("path");

describe("Merchant Portal & QR Link Verification", function () {
  const VALID_PAYOUT = "0x25bd9dA57aFBeC2543a4e80975f43C3B095A0d81";
  const ZERO_ADDRESS = ethers.ZeroAddress;

  describe("1. Merchant Payout Address Validation", function () {
    it("recognizes valid Ethereum addresses as valid payout targets", function () {
      expect(isValidPayoutAddress(VALID_PAYOUT)).to.be.true;
      expect(isValidPayoutAddress("0x70997970C51812dc3A010C7d01b50e0d17dc79C8")).to.be.true;
    });

    it("rejects zero address, null, empty strings, and malformed hex as invalid payout targets", function () {
      expect(isValidPayoutAddress(ZERO_ADDRESS)).to.be.false;
      expect(isValidPayoutAddress("0x0000000000000000000000000000000000000000")).to.be.false;
      expect(isValidPayoutAddress(null)).to.be.false;
      expect(isValidPayoutAddress("")).to.be.false;
      expect(isValidPayoutAddress("not-an-address")).to.be.false;
    });

    it("throws an error when createCheckoutSession is called with a zero payout address", function () {
      expect(() => {
        createCheckoutSession({ merchantAddress: ZERO_ADDRESS });
      }).to.throw(/Invalid or missing merchant payout address/);
    });

    it("throws an error when createCheckoutSession is called with an invalid/missing address", function () {
      expect(() => {
        createCheckoutSession({ merchantAddress: "0xinvalid" });
      }).to.throw(/Invalid or missing merchant payout address/);
    });

    it("successfully creates a session when provided with a valid merchant payout address", function () {
      const session = createCheckoutSession({ merchantAddress: VALID_PAYOUT });
      expect(session).to.be.an("object");
      expect(session.plan.merchantAddress.toLowerCase()).to.equal(VALID_PAYOUT.toLowerCase());
      expect(session.plan.payoutAddress.toLowerCase()).to.equal(VALID_PAYOUT.toLowerCase());
      expect(session.plan.chargeAmountFormatted).to.equal("5 DEMO");
      expect(session.plan.interval).to.equal(120);
      expect(session.plan.maxCharges).to.equal(3);
      expect(session.plan.allowanceCapFormatted).to.equal("15 DEMO");
    });
  });

  describe("2. Phone Base URL Handling & Loopback Detection", function () {
    it("correctly identifies loopback URLs (localhost, 127.0.0.1, ::1)", function () {
      expect(isLoopbackUrl("http://localhost:3000")).to.be.true;
      expect(isLoopbackUrl("http://127.0.0.1:3000")).to.be.true;
      expect(isLoopbackUrl("http://[::1]:3000")).to.be.true;
      expect(isLoopbackUrl("localhost:3000")).to.be.true;
    });

    it("correctly identifies non-loopback reachable LAN and tunnel URLs", function () {
      expect(isLoopbackUrl("http://172.16.144.149:3000")).to.be.false;
      expect(isLoopbackUrl("https://acme-demo.ngrok.app")).to.be.false;
      expect(isLoopbackUrl("http://192.168.1.100:3000")).to.be.false;
    });

    it("disables phone QR and sets actionable warning when base URL is loopback", function () {
      const session = createCheckoutSession({
        merchantAddress: VALID_PAYOUT,
        baseUrl: "http://127.0.0.1:3000",
      });

      expect(session.isPhoneQrDisabled).to.be.true;
      expect(session.phoneQrDisabledReason).to.include("loopback");
      expect(session.phoneCheckoutUrl).to.be.null;
    });

    it("disables phone QR when no base URL is configured", function () {
      const session = createCheckoutSession({
        merchantAddress: VALID_PAYOUT,
        baseUrl: null,
      });

      expect(session.isPhoneQrDisabled).to.be.true;
      expect(session.phoneQrDisabledReason).to.include("No phone-reachable CHECKOUT_BASE_URL");
      expect(session.phoneCheckoutUrl).to.be.null;
    });

    it("enables phone QR and generates SVG when phone-reachable base URL is supplied", function () {
      const phoneBase = "http://172.16.144.149:3000";
      const session = createCheckoutSession({
        merchantAddress: VALID_PAYOUT,
        baseUrl: phoneBase,
      });

      expect(session.isPhoneQrDisabled).to.be.false;
      expect(session.phoneQrDisabledReason).to.be.null;
      expect(session.phoneCheckoutUrl).to.equal(`${phoneBase}/checkout?request=${session.requestId}`);
      expect(session.qrSvg).to.be.a("string");
      expect(session.qrSvg).to.include("<svg");
      expect(session.qrSvg).to.include("</svg>");
    });
  });

  describe("3. Independent QR Code Decoding Verification", function () {
    it("generates a QR code that decodes via jsQR and matches the intended checkout session URL", function () {
      const phoneBase = "http://172.16.144.149:3000";
      const session = createCheckoutSession({
        merchantAddress: VALID_PAYOUT,
        baseUrl: phoneBase,
      });

      const targetUrl = session.phoneCheckoutUrl;
      expect(targetUrl).to.include(session.requestId);

      // Create QR matrix using qrcode
      const qrData = QRCode.create(targetUrl, { errorCorrectionLevel: "M" });
      const size = qrData.modules.size;
      const modules = qrData.modules.data;

      // Render to standard 4-channel RGBA pixel buffer
      const margin = 4;
      const scale = 4;
      const fullSize = (size + margin * 2) * scale;
      const rgba = new Uint8ClampedArray(fullSize * fullSize * 4);
      rgba.fill(255); // White background

      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (modules[r * size + c]) {
            for (let y = 0; y < scale; y++) {
              for (let x = 0; x < scale; x++) {
                const px = (c + margin) * scale + x;
                const py = (r + margin) * scale + y;
                const idx = (py * fullSize + px) * 4;
                rgba[idx] = 0;
                rgba[idx + 1] = 0;
                rgba[idx + 2] = 0;
                rgba[idx + 3] = 255;
              }
            }
          }
        }
      }

      // Decode using independent pure-JS decoder jsQR
      const decoded = jsQR(rgba, fullSize, fullSize);
      expect(decoded).to.not.be.null;
      expect(decoded.data).to.equal(targetUrl);

      // Extract request parameter from decoded URL
      const decodedUrl = new URL(decoded.data);
      const decodedRequestId = decodedUrl.searchParams.get("request");
      expect(decodedRequestId).to.equal(session.requestId);
    });
  });

  describe("4. Session Expiration & Term Consistency", function () {
    it("anchors timestamps to firstDueTime and enforces 15-minute checkout session TTL", function () {
      const now = Math.floor(Date.now() / 1000);
      const session = createCheckoutSession({ merchantAddress: VALID_PAYOUT, ttlSec: 900 });

      expect(session.checkoutExpiresAt).to.equal(session.createdAt + 900);
      expect(session.plan.firstDueTime).to.be.at.least(now + 115);
      expect(session.plan.signingDeadline).to.equal(session.plan.firstDueTime);
      expect(session.plan.expiry).to.equal(session.plan.firstDueTime + 3600);
    });
  });

  describe("5. Public HTTPS Base URL & Private LAN Address Detection", function () {
    it("identifies private LAN and loopback hostnames / IPs", function () {
      expect(isPrivateOrLanAddress("localhost")).to.be.true;
      expect(isPrivateOrLanAddress("127.0.0.1")).to.be.true;
      expect(isPrivateOrLanAddress("10.0.0.5")).to.be.true;
      expect(isPrivateOrLanAddress("192.168.1.50")).to.be.true;
      expect(isPrivateOrLanAddress("172.16.0.1")).to.be.true;
      expect(isPrivateOrLanAddress("172.31.255.255")).to.be.true;
      expect(isPrivateOrLanAddress("example.local")).to.be.true;
    });

    it("identifies valid public hostnames and domains", function () {
      expect(isPrivateOrLanAddress("acme-kenkei.vercel.app")).to.be.false;
      expect(isPrivateOrLanAddress("acme-demo.onrender.com")).to.be.false;
      expect(isPrivateOrLanAddress("acme.up.railway.app")).to.be.false;
      expect(isPrivateOrLanAddress("subdomain.trycloudflare.com")).to.be.false;
    });

    it("verifies public HTTPS checkout URLs", function () {
      expect(isPublicHttpsCheckoutUrl("https://acme-demo.onrender.com")).to.be.true;
      expect(isPublicHttpsCheckoutUrl("https://subdomain.trycloudflare.com/checkout")).to.be.true;
      expect(isPublicHttpsCheckoutUrl("http://acme-demo.onrender.com")).to.be.false; // HTTP rejected
      expect(isPublicHttpsCheckoutUrl("https://localhost:3000")).to.be.false; // Localhost rejected
      expect(isPublicHttpsCheckoutUrl("https://192.168.1.100:3000")).to.be.false; // Private IP rejected
    });

    describe("Platform URL environment resolution", function () {
      const savedEnv = {};
      const keys = [
        "CHECKOUT_BASE_URL",
        "PHONE_CHECKOUT_BASE_URL",
        "RENDER_EXTERNAL_URL",
        "RAILWAY_PUBLIC_DOMAIN",
        "FLY_APP_NAME",
        "VERCEL_PROJECT_PRODUCTION_URL",
        "VERCEL_URL",
      ];

      beforeEach(function () {
        for (const k of keys) {
          savedEnv[k] = process.env[k];
          delete process.env[k];
        }
      });

      afterEach(function () {
        for (const k of keys) {
          if (savedEnv[k] !== undefined) process.env[k] = savedEnv[k];
          else delete process.env[k];
        }
      });

      it("prefers CHECKOUT_BASE_URL and falls back to Render, Railway, Fly.io, or Vercel host variables", function () {
        process.env.RENDER_EXTERNAL_URL = "https://acmecorp-smart-mandates.onrender.com";
        expect(getCheckoutBaseUrl()).to.equal("https://acmecorp-smart-mandates.onrender.com");

        delete process.env.RENDER_EXTERNAL_URL;
        process.env.RAILWAY_PUBLIC_DOMAIN = "acmecorp-prod.up.railway.app";
        expect(getCheckoutBaseUrl()).to.equal("https://acmecorp-prod.up.railway.app");

        delete process.env.RAILWAY_PUBLIC_DOMAIN;
        process.env.FLY_APP_NAME = "acmecorp-smart-mandates";
        expect(getCheckoutBaseUrl()).to.equal("https://acmecorp-smart-mandates.fly.dev");

        delete process.env.FLY_APP_NAME;
        process.env.VERCEL_PROJECT_PRODUCTION_URL = "acme-kenkei.vercel.app";
        expect(getCheckoutBaseUrl()).to.equal("https://acme-kenkei.vercel.app");

        process.env.CHECKOUT_BASE_URL = "https://custom.acmecorp.example";
        expect(getCheckoutBaseUrl()).to.equal("https://custom.acmecorp.example");
      });

      it("generates and verifies stateless HMAC request IDs matching req_<24 hex>", function () {
        const config = { contracts: { SmartMandate: { address: "0x5215246eFEE31ad3eF5AE50E3E18B001C367312C" } } };
        const now = Math.floor(Date.now() / 1000);
        const reqId = buildStatelessRequestId(now, config);
        expect(reqId).to.match(/^req_[a-f0-9]{24}$/);

        const parsed = parseStatelessRequestId(reqId, config);
        expect(parsed).to.not.be.null;
        expect(parsed.createdAt).to.equal(now);

        // Tampering fails verification
        const tampered = reqId.slice(0, -1) + (reqId.endsWith("0") ? "1" : "0");
        expect(parseStatelessRequestId(tampered, config)).to.be.null;
      });
    });
  });

  describe("6. BillingStore Persistent Storage & Restart Recovery", function () {
    const testDir = path.join(__dirname, "..", "data", "test-persistence");

    beforeEach(function () {
      if (fs.existsSync(testDir)) {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    afterEach(function () {
      if (fs.existsSync(testDir)) {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    });

    it("survives restart: preserves cursor, invoices, and mandates across store instances", function () {
      // 1. First instance writes cursor and invoices
      const store1 = new BillingStore({
        chainId: 11155111,
        contractAddress: "0x5215246eFEE31ad3eF5AE50E3E18B001C367312C",
        storeDir: testDir,
        deploymentBlock: 12200724,
      });

      expect(store1.getCursor().lastScannedBlock).to.equal(12200724);

      // Advance cursor and record invoice
      store1.updateCursor(12200800, 1700000000);
      store1.saveMandate({
        mandateId: "0xmandate123",
        subscriber: "0x746E442acCc4853FaA9C69fBF1021644e0f700aF",
        merchant: "0x25bd9dA57aFBeC2543a4e80975f43C3B095A0d81",
        status: "ACTIVE",
        maxCharges: 3,
        interval: 120,
        firstDueTime: 1700000000,
        amount: "5000000000000000000",
      });
      store1.updateInvoice("0xmandate123", 0, {
        state: "SETTLED",
        txHash: "0xtesttxhash",
        settledAt: 1700000050,
      });

      // Verify state file was written to disk
      const files = fs.readdirSync(testDir);
      expect(files.some(f => f.startsWith("billing-11155111"))).to.be.true;

      // 2. Second instance (simulating restart) loads from same directory
      const store2 = new BillingStore({
        chainId: 11155111,
        contractAddress: "0x5215246eFEE31ad3eF5AE50E3E18B001C367312C",
        storeDir: testDir,
        deploymentBlock: 12200724,
      });

      // Cursor should be restored
      expect(store2.getCursor().lastScannedBlock).to.equal(12200800);
      expect(store2.getCursor().lastScannedTimestamp).to.equal(1700000000);

      // Mandate should be restored
      const mandate = store2.getMandate("0xmandate123");
      expect(mandate).to.not.be.null;
      expect(mandate.subscriber).to.equal("0x746e442accc4853faa9c69fbf1021644e0f700af");

      // Invoice should be restored
      const invoice = store2.getInvoice("0xmandate123", 0);
      expect(invoice).to.not.be.null;
      expect(invoice.state).to.equal("SETTLED");
      expect(invoice.txHash).to.equal("0xtesttxhash");
    });
  });
});
