# AI Steering Audit — Track C (Easy Rent Bali Assessment)

**Candidate:** Achmad Zacky  
**AI Coding Workflow:** Google Antigravity (Strict Non-Agentic / Human-in-the-Loop Mentor Mode)  
**Verification Artifacts:** Verifiable raw session transcript exported under `ai_session_logs/raw_logs/antigravity_session_transcript.jsonl`

---

## Operating Governance Summary

To ensure full architectural ownership and avoid blind copy-paste coding, the AI assistant was constrained from the start under a strict **Human-in-the-Loop (Non-Agentic by Default)** protocol:

- All file edits, Git operations, and terminal verifications were executed and audited manually by the candidate.
- Every AI-proposed configuration, architecture document, and code module was validated against the official assessment specification and local TypeScript 7 (`strict: true`) compiler checks before committing.

---

## Concrete Candidate Steering Instances

### Instance 1: Diagnosing & Fixing Flawed TypeScript 7 Compiler Configuration (`TS5108` & `TS2591`)

- **File Affected:** `tsconfig.json`
- **Flawed AI Output:**  
  During workspace initialization, the AI generated a legacy TypeScript 5 configuration using `"module": "CommonJS"`, `"moduleResolution": "Node"` (legacy `node10`), and omitted explicit `"types": ["node"]`.
- **Failure Observed:**
  1. Running `npm run typecheck` proactively before writing application code exposed **`error TS5108: Option 'moduleResolution=node10' has been removed`** under TypeScript `7.0.2`.
  2. Upon authoring `src/patch/lock_manager.ts` (`import { randomUUID } from "node:crypto"`), TypeScript 7 raised **`error TS2591: Cannot find name 'node:crypto'`** because TS 7 no longer auto-loads `node_modules/@types` implicitly.
- **Candidate Steering & Resolution:**
  1. Proactively executed compiler verification early rather than deferring until feature completion, directing migration to modern `"module": "NodeNext"` and `"moduleResolution": "NodeNext"`.
  2. Independently verified `@types/node` installation and explicitly added `"types": ["node"]` in `tsconfig.json`, resolving all type errors (`0 errors, 0 warnings`) across the entire workspace.
- **Impact:** Prevented late-stage build failures and guaranteed reproducible `npm run typecheck` and `npm run build` execution on modern Node.js v24 + TypeScript 7 environments.

---

### Instance 2: Rejecting Monolithic Patch Design & Steering Modular Clean Code Architecture (SRP)

- **Files Affected:** `src/patch/*` and `src/engine/*`
- **Flawed AI Output:**  
  For Part 2 (Concurrency Patch), the AI initially placed all domain interfaces, `AtomicLockManager`, `MockPaymentGateway`, and `CheckoutHandler` inside a single monolithic ~240-line `src/patch/checkout_handler.ts` file. This violated the Single Responsibility Principle (SRP), mixed infrastructure mocks with business orchestration, and reduced readability for code reviewers.
- **Candidate Steering & Resolution:**  
  Drawing on backend engineering best practices, the candidate pushed back on the monolithic draft and steered a clean modular decomposition while preserving 100% compatibility with the exact assessment entry paths:
  - `src/patch/types.ts` — domain interfaces & response contracts
  - `src/patch/lock_manager.ts` — isolated synchronous `AtomicLockManager`
  - `src/patch/payment_gateway.ts` — isolated `MockPaymentGateway` latency/capture tracker
  - `src/patch/checkout_handler.ts` — clean orchestrator entry point & public facade re-exports
  - `src/patch/test_concurrency.ts` — independent 5-way race, replay, and retry-storm test runner

  The same modular discipline was then proactively enforced in Part 3 (`src/engine/types.ts`, `rules.ts`, `triage_engine.ts`, `dispatcher.ts`).

- **Impact:** Significantly improved maintainability, test isolation, and readability without breaking any required deliverable paths.

---

### Instance 3: Auditing Official Assessment Boundaries & Hardening Network/Data Specifications

- **Files Affected:** `docs/NETWORK_ARCHITECTURE.md`, `src/patch/test_concurrency.ts`
- **Flaw / Risk Caught:**
  1. **Official Spec Audit:** Early in the session, the candidate uploaded the official PDF specification directly so the AI could audit every numerical threshold, VLAN subnet, error log payload, and telemetry record against the working spec.
  2. **VLAN 50 CIDR Boundary Alignment & Subnet Verification:** While authoring `docs/NETWORK_ARCHITECTURE.md`, a subnet typo (`10.10.30.0/2` instead of `/24`) was caught during review, and VLAN 50 (`172.16.50.0/22`) was explicitly documented with a CIDR alignment engineering note (canonical `/22` block `172.16.48.0/22`, capping the DHCP scope at `172.16.51.250` so guest leases never cross the `.51.255` broadcast boundary).
  3. **Strict Domain Isolation Between Part 2 & Part 3 Datasets:** Before committing Part 2, the candidate audited `CheckoutRequest[]` test data vs. `data/outage_telemetry.json` to confirm that Part 2 tests stayed strictly anchored to the official deadlock log (`erb_kuta_9941` / `car_avanza_04` / `cust_foreign_881`) rather than conflating IoT telemetry records from Part 3.
- **Impact:** Eliminated documentation/network configuration defects and ensured deterministic alignment with every grading criterion in Option C.
