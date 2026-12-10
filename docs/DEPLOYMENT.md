# AcmeCorp Smart Mandates — Persistent Cloud Deployment Guide

This guide configures AcmeCorp for a public Sepolia demo on a persistent Node/container host (`Render`, `Fly.io`, or `Railway`) serving the frontend, REST API, and continuous single-instance keeper daemon from one HTTPS origin.

---

## Architecture Requirements

1. **Single Persistent Instance (`numInstances: 1`)**: Runs one HTTP server + one `ChargeWorker` polling daemon (`5000ms` interval) so automated Sepolia charges do not duplicate across workers.
2. **Persistent Disk Storage (`DATA_DIR`)**: Mounts a persistent disk/volume (`/var/data` on Render, `/data` on Fly.io/Railway) so `billing-11155111-0x5215246e.json` retains `cursor.lastScannedBlock`, registered mandates, invoices, and charge attempts across restarts.
3. **Existing Sepolia Contracts**: Reuses deployed Sepolia contracts in [contracts-sepolia.json](../frontend/contracts-sepolia.json):
   - `DemoToken`: `0x24cA6f71be24c9B853550D9B3ce6Fc9a081a2Ae1`
   - `SmartMandate`: `0x5215246eFEE31ad3eF5AE50E3E18B001C367312C` (Deployment Block: `12200724`)
4. **Disabled Public Mutators**: In Sepolia mode, `POST /api/faucet` and `POST /api/worker/tick` return `403 Forbidden`.
5. **Key Isolation**: Only `KEEPER_PRIVATE_KEY` and `SEPOLIA_RPC_URL` are supplied to the server environment (`SEPOLIA_RPC_URL` is used strictly server-side by the keeper and never returned by `/api/network` or `/api/contracts`). Leave `DEPLOYER_PRIVATE_KEY` on your local workstation.

---

## Required Server Environment Variables

Configure these environment variables on your host (**do not commit secrets to Git**):

| Variable | Value / Description |
| :--- | :--- |
| `PORT` | Assigned automatically by host (defaults to `3000`) |
| `NETWORK` | `sepolia` |
| `DATA_DIR` | Mounted volume path (`/var/data` on Render, `/data` on Fly.io/Railway) |
| `CONFIRMATIONS_REQUIRED` | `1` |
| `BANK_PROVIDER` | `mock` |
| `SEPOLIA_RPC_URL` | Sepolia JSON-RPC URL (kept server-side only) |
| `KEEPER_PRIVATE_KEY` | Dedicated keeper private key (`0x0752c9d1188A38d377B1Bc4371e252cd08a936dD`) |
| `MERCHANT_ADDRESS` | Merchant payout address (`0x25bd9dA57aFBeC2543a4e80975f43C3B095A0d81`) |
| `CHECKOUT_BASE_URL` | Public HTTPS URL of your deployed service (optional on Render/Railway/Fly as platform URL vars are detected automatically, recommended explicit `https://...`) |

---

## Option A: Deploy on Render (`render.yaml`)

Cost: **~$7.25/mo** (`starter` web service `$7/mo` + `1 GB` persistent disk `$0.25/mo` — required because free tier instances spin down and lack persistent disks).

1. Push the `public-demo-prep` branch to GitHub.
2. In Render Dashboard: **New + -> Blueprint** -> connect `Kenkei69/AcmeCorp` and select branch `public-demo-prep`.
3. Render reads [render.yaml](../render.yaml) and prompts for secret environment variables (`SEPOLIA_RPC_URL`, `KEEPER_PRIVATE_KEY`, `MERCHANT_ADDRESS`, `CHECKOUT_BASE_URL`).
4. Health check hits `GET /healthz`.

---

## Option B: Deploy on Fly.io (`fly.toml` + `Dockerfile`)

Cost: **$0.00/mo** within Fly.io free resource allowances (1 shared-cpu-1x VM + 1 GB volume; minimum billing card may be required on account).

```bash
fly launch --no-deploy --copy-config
fly volumes create acmecorp_data --size 1 --region sin
fly secrets set \
  SEPOLIA_RPC_URL="<rpc-url>" \
  KEEPER_PRIVATE_KEY="<keeper-key>" \
  MERCHANT_ADDRESS="0x25bd9dA57aFBeC2543a4e80975f43C3B095A0d81" \
  CHECKOUT_BASE_URL="https://acmecorp-smart-mandates.fly.dev"
fly deploy
```

---

## Option C: Deploy on Railway (`Dockerfile`)

Cost: **~$5.00/mo** (covered by Railway trial credits).

1. Create a new Railway project from GitHub repo `Kenkei69/AcmeCorp` (`public-demo-prep` branch).
2. Attach a **Volume** mounted at `/data`.
3. Set `NETWORK=sepolia`, `DATA_DIR=/data`, `CONFIRMATIONS_REQUIRED=1`, `BANK_PROVIDER=mock`, `SEPOLIA_RPC_URL`, `KEEPER_PRIVATE_KEY`, `MERCHANT_ADDRESS`, and generate a public domain (or set `CHECKOUT_BASE_URL`).
4. Railway detects `Dockerfile` and runs `GET /healthz`.

---

## Verifying Persistence Across Restarts

1. Query live cursor and invoice state before restart:
   ```bash
   curl https://<your-public-host>/api/invoices
   ```
   Note `cursor.lastScannedBlock` and invoice count/states.
2. Trigger a container/service restart in the host dashboard (or `fly machine restart`).
3. Confirm `GET /healthz` returns `ok: true`, `keeperActive: true`, and `lastScannedBlock` resumes from the persisted block rather than resetting to `0` or `12200724`, and that existing `SETTLED` invoices remain intact without duplicate charges.
