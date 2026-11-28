# Easy Rent Bali — Technical Assessment (Track C)

**Track C: Infrastructure, Concurrency & Fleet Reliability**  
_Incident Scenario: **The Kuta Sunset Outage** (Peak Turnover — 18:30 WITA)_

This repository contains the complete network architecture, root cause analysis, concurrency-safe checkout patch, real-time fleet triage & resilient alert dispatcher, and verifiable AI-assisted engineering audit for **Easy Rent Bali — IT Operations & Support Engineer**.

---

## Deliverables Overview

| Component                             | Deliverable Path                                                                                                                                                                                               | Key Engineering Highlights                                                                                                                                                                                                                                                                                                        |
| :------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Part 1: Branch Network & Failover** | [`docs/NETWORK_ARCHITECTURE.md`](./docs/NETWORK_ARCHITECTURE.md)                                                                                                                                               | Mermaid.js topology (`Kuta Hub ↔ HQ Renon VPN ↔ Cloud`), 5-VLAN `802.1Q` matrix with DHCP scopes, `DSCP EF` POS priority, Zero-Trust Default-Deny firewall, VLAN 50 `/22` CIDR alignment note, sub-3s Dual-WAN failover (`2.3–2.5s`), `60s` failback hysteresis, and automated `< 128 kbps` / DROP Guest Wi-Fi shaping on `WAN2`. |
| **Part 2A: Concurrency RCA**          | [`docs/RCA.md`](./docs/RCA.md)                                                                                                                                                                                 | Deep breakdown of PostgreSQL `40P01` deadlock (`Process 9182` vs. `9188` on `vehicle_reservations` for `car_avanza_04`), why WAN2 retries triggered duplicate card captures, Mermaid sequence diagram, and PostgreSQL (`FOR UPDATE NOWAIT`, unique partial index) + Redis lock remediation blueprint.                             |
| **Part 2B: Thread-Safe Patch & Test** | [`src/patch/checkout_handler.ts`](./src/patch/checkout_handler.ts)<br/>[`src/patch/test_concurrency.ts`](./src/patch/test_concurrency.ts)                                                                      | Modular Clean Code implementation (`types.ts`, `lock_manager.ts`, `payment_gateway.ts`, `checkout_handler.ts`): synchronous atomic per-vehicle lease lock, strict `Idempotency-Key` deduplication (`IN_PROGRESS` / `COMPLETED` / `FAILED`), graceful `409 Conflict`, and automated 5-way race + replay + retry-storm tests.       |
| **Part 3: Fleet Triage & Dispatcher** | [`src/engine/triage_engine.ts`](./src/engine/triage_engine.ts)<br/>[`src/engine/dispatcher.ts`](./src/engine/dispatcher.ts)<br/>[`output/incident_reconciliation.json`](./output/incident_reconciliation.json) | Modular fleet telemetry processor (`types.ts`, `rules.ts`, `triage_engine.ts`, `dispatcher.ts`) ingesting `data/outage_telemetry.json`, evaluating all 3 rules independently (no `else if` suppression), dispatching alerts with **Exponential Backoff + Equal Jitter**, and exporting full reconciliation logs.                  |
| **AI-First Policy & Steering Audit**  | [`ai_session_logs/STEERING_AUDIT.md`](./ai_session_logs/STEERING_AUDIT.md)<br/>[`ai_session_logs/raw_logs/`](./ai_session_logs/raw_logs/)                                                                      | Documents 3 concrete candidate-steered fixes (TypeScript 7 breaking changes `TS5108`/`TS2591`, SRP modular refactor, and official spec/CIDR/dataset audits) backed by the verifiable raw Antigravity session transcript.                                                                                                          |

---

## Repository Structure

```text
easy-rent-bali-assessment/
├── docs/
│   ├── NETWORK_ARCHITECTURE.md
│   └── RCA.md
├── src/
│   ├── patch/
│   │   ├── types.ts
│   │   ├── lock_manager.ts
│   │   ├── payment_gateway.ts
│   │   ├── checkout_handler.ts      # Entry-point orchestrator
│   │   └── test_concurrency.ts      # 5-way concurrency & idempotency tests
│   └── engine/
│       ├── types.ts
│       ├── rules.ts
│       ├── triage_engine.ts         # Telemetry ingestion & independent tagging
│       └── dispatcher.ts            # Exponential backoff + jitter & JSON export
├── data/
│   └── outage_telemetry.json        # Official 8-vehicle Kuta Hub dataset
├── output/
│   └── incident_reconciliation.json # Generated reconciliation & retry audit log
├── ai_session_logs/
│   ├── STEERING_AUDIT.md
│   └── raw_logs/
│       └── antigravity_session_transcript.jsonl
├── package.json
├── tsconfig.json
└── README.md
```

---

## Setup & Execution Guide

### Prerequisites

- **Node.js v20+** (verified on `v24.21.0`)
- **npm** (verified on `11.19.0`)

### 1. Install Dependencies

```bash
npm install
```

### 2. Type-Check & Build (TypeScript `strict: true`)

```bash
npm run typecheck
npm run build
```

### 3. Run Part 2 — Checkout Concurrency & Idempotency Test

```bash
npm run test:concurrency
```

**Expected Output:**

- **Test 1 (5 simultaneous competing requests for `car_avanza_04`):** Exactly `1 × HTTP 201`, `4 × HTTP 409 Conflict (VEHICLE_LOCK_CONTENTION)`, `total captures = 1`.
- **Test 2 (Delayed Idempotency Replay after WAN2 packet drop):** Returns cached `HTTP 201` (`idempotent_replay: true`), `total captures = 1`.
- **Test 3 (5 simultaneous identical-key kiosk retry storm):** Exactly `1 × HTTP 201`, `4 × HTTP 409 Conflict (IDEMPOTENCY_IN_PROGRESS)`, `total captures = 1`.

### 4. Run Part 3 — Fleet Triage Engine & Resilient Dispatcher

```bash
npm run run:triage
npm run run:dispatch
```

**Expected Output:**

- Evaluates **8 vehicles** from `data/outage_telemetry.json`:
  - **2 Healthy:** `iot_car_01`, `iot_car_07`
  - **6 Flagged Incidents:**
    - `iot_car_02` → `CRITICAL_SECURITY_ALERT` _(available vehicle moving at 52 km/h)_
    - `iot_car_03` → `MAINTENANCE_REQUIRED` _(battery 11.2V < 11.5V)_
    - `iot_car_04` → `MAINTENANCE_REQUIRED` _(fuel 9% < 15%)_
    - `iot_car_05` → `CRITICAL_SECURITY_ALERT` _(entered `RESTRICTED_OFFROAD_BATUKARU`)_
    - `iot_car_06` → `OFFLINE_TELEMETRY_DROP` _(active rented car silent 1320s = 22.0 mins > 15 mins)_
    - `iot_car_08` → `MAINTENANCE_REQUIRED` _(both battery 11.3V < 11.5V AND fuel 11% < 15% recorded)_
- Dispatches all 6 structured alerts across simulated WAN2 cellular packet drops using **Exponential Backoff + Equal Jitter**, exporting full retry logs and reconciliation summary to `output/incident_reconciliation.json`.
