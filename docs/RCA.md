# Root Cause Analysis (RCA) — Checkout Deadlock & Duplicate Payment Captures

**Incident:** The Kuta Sunset Outage (Peak Turnover — 18:30 WITA)  
**Affected Service:** Kuta Hub Self-Service Kiosk Checkout (`CheckoutWorker`)  
**Affected Resource:** `vehicle_id: "car_avanza_04"` (`booking_id: "erb_kuta_9941"`, `customer_id: "cust_foreign_881"`)  
**Severity:** SEV-1 (Revenue Integrity & Customer Impact — Duplicate Credit Card Captures + Locked Inventory)

---

## 1. Incident Evidence (Production Error Log)

```text
[2026-10-29T18:32:14.218+08:00] ERROR [CheckoutWorker] TransactionRollbackError: deadlock detected
Process 9182 waits for ExclusiveLock on relation 'vehicle_reservations'; blocked by process 9188.
Payload: { "booking_id": "erb_kuta_9941", "vehicle_id": "car_avanza_04", "customer_id": "cust_foreign_881" }
```

---

## 2. Executive Summary

During the 18:30 WITA thunderstorm at Kuta Hub, primary fiber (`WAN1`) failed over to an unstable cellular uplink (`WAN2`) experiencing `> 400 ms` jitter, `18%` packet loss, and connection flapping. Unthrottled Guest Wi-Fi saturated `WAN2`, causing self-service kiosk checkout requests to time out before responses returned.

Because kiosk clients executed blind automatic retries without an **`Idempotency-Key`**, multiple `CheckoutWorker` processes concurrently processed checkout attempts for the same vehicle (`car_avanza_04`). Holding database locks open across slow external payment gateway HTTP calls created a circular lock wait (`Process 9182` ↔ `Process 9188`) resulting in PostgreSQL deadlock rollbacks (`SQLSTATE 40P01`), while external credit card captures succeeded multiple times without confirmed vehicle holds.

---

## 3. Deep Technical Root Cause Breakdown

### 3.1 Why Kiosk Retries Triggered a Transactional Deadlock

1. **Retry Storm Over Lossy WAN2:**  
   The kiosk sent `POST /checkout` for `car_avanza_04`. Packet loss (18%) dropped either the acknowledgement or HTTP response on the return path. The kiosk hit its client timeout (e.g., 5s) and immediately fired duplicate retry requests while the first server-side worker was still running.
2. **Database Locks Held Across Network I/O (Anti-Pattern):**  
   `CheckoutWorker` opened a PostgreSQL transaction (`BEGIN`), acquired row/relation locks on `vehicles` and `vehicle_reservations`, and then invoked the **external Payment Gateway API over the degraded WAN2 link** before calling `COMMIT`. Instead of lasting `< 20 ms`, each database lock stayed open for `5–15+ seconds`, dramatically expanding the concurrency collision window.
3. **Circular Wait & Lock Escalation (`Process 9182` vs. `Process 9188`):**
   - **Process `9188`** started first for `car_avanza_04`, acquiring a lock on `vehicle_reservations` (and/or holding a shared/index lock while waiting on an update to `vehicles` or `bookings` row `erb_kuta_9941`).
   - **Process `9182`** (triggered by a concurrent retry or competing kiosk checkout) acquired a lock on `bookings`/`vehicles` first and then requested an `ExclusiveLock` on `vehicle_reservations` to reserve `car_avanza_04`.
   - Because `9182` waited on `9188` and `9188` waited on `9182`, PostgreSQL's deadlock detector (`deadlock_timeout = 1s`) intervened, terminated `Process 9182` with `deadlock detected` (`40P01`), and rolled back its transaction.
   - The resulting `500 Internal Server Error` prompted yet another kiosk retry, creating a self-reinforcing retry storm and leaving vehicle status inconsistent/locked.

### 3.2 Why Payments Were Captured Without Confirmed Vehicle Holds

1. **No Strict Idempotency Key Deduplication:**  
   Neither the Checkout API nor the downstream Payment Gateway request carried a deterministic `Idempotency-Key` tied to the customer's checkout intent. Every kiosk retry was treated as an independent billable transaction, causing **duplicate credit card captures**.
2. **Non-Atomic Boundary Between Local DB and External Payment Gateway:**  
   A PostgreSQL `ROLLBACK` can only undo local SQL writes—it **cannot** automatically reverse a completed HTTP `POST /charges/capture` already executed on a third-party Payment Gateway.
3. **Wrong Operation Sequence (Capture-Inside-Transaction Instead of Hold-First):**  
   The worker executed payment capture _before_ securing a committed database hold. When `Process 9182` captured the card and then rolled back on deadlock (or when `Process 9188`'s response was lost on WAN2 while a retry charged again), the Payment Gateway recorded successful money captures while `vehicle_reservations` contained no confirmed hold.

### 3.3 Failure Sequence vs. Remediated Sequence

```mermaid
sequenceDiagram
    autonumber
    participant K as Kuta Kiosk (VLAN 20)
    participant W1 as CheckoutWorker (PID 9188)
    participant W2 as CheckoutWorker (PID 9182)
    participant DB as PostgreSQL (vehicle_reservations)
    participant PG as Payment Gateway

    Note over K,PG: BROKEN FLOW (The Kuta Sunset Outage)
    K->>W1: POST /checkout (car_avanza_04, no Idempotency-Key)
    W1->>DB: BEGIN + Lock vehicle_reservations
    W1->>PG: Capture Card (slow over WAN2)
    Note over K: WAN2 18% packet loss -> Kiosk times out & retries!
    K->>W2: Retry POST /checkout (car_avanza_04)
    W2->>DB: BEGIN + Lock vehicles -> waits ExclusiveLock on vehicle_reservations
    W2->>PG: Duplicate Capture Card (2nd charge!)
    DB-->>W2: ERROR 40P01 Deadlock Detected -> ROLLBACK
    Note over K,PG: Result: Card charged 2x, reservation rolled back / car stuck locked
```

---

## 4. Remediation Strategy (Application & Database Architecture)

### 4.1 Never Hold DB Transactions Open Across External Network I/O

Decouple reservation locking from external payment execution using a **3-step Hold → Pay → Confirm** workflow:

1. **Phase 1 — Atomic Vehicle Hold (Short DB Tx, `< 20 ms`):**  
   Acquire a per-vehicle atomic lock (`vehicle_id`) and persist a short-lived `HELD` reservation with TTL (e.g., 5 minutes). Commit immediately before touching any external network call.
2. **Phase 2 — Idempotent Payment Execution (Outside DB Tx):**  
   Call the Payment Gateway passing the client's `Idempotency-Key` (prefer **Authorize → Capture**). If the same key is replayed due to WAN2 packet loss, both our API and the Payment Gateway return the cached outcome with **zero duplicate captures**.
3. **Phase 3 — Confirm or Compensate:**
   - On payment success: commit `HELD -> CONFIRMED` and mark the idempotency record `COMPLETED`.
   - On payment failure/timeout: release the hold (`HELD -> RELEASED`), mark idempotency `FAILED` (or trigger async void/refund reconciliation via transactional outbox if capture status is ambiguous).

### 4.2 Database-Level Protections (PostgreSQL Production Blueprint)

```sql
-- 1. Enforce at most ONE active hold/confirmed reservation per vehicle at the DB engine level
CREATE UNIQUE INDEX idx_unique_active_vehicle_reservation
ON vehicle_reservations (vehicle_id)
WHERE status IN ('HELD', 'CONFIRMED');

-- 2. Dedicated idempotency ledger to deduplicate retry storms
CREATE TABLE idempotency_keys (
    idempotency_key VARCHAR(128) PRIMARY KEY,
    vehicle_id      VARCHAR(64)  NOT NULL,
    status          VARCHAR(16)  NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED', 'FAILED')),
    response_code   INT,
    response_body   JSONB,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 3. Fail-fast non-blocking row lock (returns SQLSTATE 55P03 instead of waiting/deadlocking)
SELECT id, status
FROM vehicles
WHERE vehicle_id = $1
FOR UPDATE NOWAIT;
```

- **Why `FOR UPDATE NOWAIT` + Unique Partial Index?**  
  Instead of queuing conflicting workers until a circular deadlock occurs (`40P01`), PostgreSQL fails fast with `55P03` (`lock_not_available`) or `23505` (`unique_violation`), which the API translates cleanly into **`HTTP 409 Conflict`**.
- **Consistent Lock Ordering:**  
  Every multi-table transaction must acquire locks in a strict global order (`vehicles` → `vehicle_reservations` → `bookings`) to eliminate circular waits altogether.

### 4.3 Application-Level Distributed Locking & Idempotency (Local Patch)

In production distributed deployments (multiple `CheckoutWorker` instances), pair PostgreSQL constraints with a **Redis Distributed Lock**:

- **Acquire atomically:** `SET lock:vehicle:{vehicle_id} {owner_token} NX PX 10000`
- **Release safely via Lua script (compare-and-delete):** Only delete the key if its value still matches `{owner_token}`—preventing a stalled worker whose lease expired from accidentally deleting another worker's active lock.
- **Idempotency state machine:**
  - Key unseen → atomically insert `IN_PROGRESS` before any `await`.
  - Key `IN_PROGRESS` (concurrent duplicate retry) → return **`409 Conflict`** (`REQUEST_IN_PROGRESS`) without double-charging.
  - Key `COMPLETED` (delayed retry after WAN2 packet loss) → return the original `201 Created` cached payload **without invoking the Payment Gateway again**.

This exact concurrency-safe architecture is implemented and verified deterministically in:

- `src/patch/checkout_handler.ts` (Atomic per-vehicle lease lock + strict idempotency ledger + graceful `409 Conflict`)
- `src/patch/test_concurrency.ts` (Automated 5-way simultaneous race test + idempotency replay test proving **1 success, 4 conflicts, exactly 1 payment capture**)

---

## 5. Preventive Action Items

| Priority | Action Item                                                                                     | Owner                 | Target    |
| :------- | :---------------------------------------------------------------------------------------------- | :-------------------- | :-------- |
| **P0**   | Deploy `checkout_handler.ts` patch (atomic lock + strict `Idempotency-Key` + `409 Conflict`)    | Backend Eng           | Immediate |
| **P0**   | Add PostgreSQL `idx_unique_active_vehicle_reservation` partial index & `FOR UPDATE NOWAIT`      | DBA / Backend         | Immediate |
| **P0**   | Enforce Kuta Hub Dual-WAN failover (`< 3s`) & WAN2 Guest Wi-Fi throttle (`< 128 kbps`)          | IT Ops / NetEng       | Immediate |
| **P1**   | Update Kiosk firmware to send deterministic `Idempotency-Key` + exponential backoff with jitter | Kiosk Team            | Sprint +1 |
| **P1**   | Deploy asynchronous payment reconciliation worker (void/refund orphaned captures)               | Backend / Finance Ops | Sprint +1 |
