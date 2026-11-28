import { strictEqual, ok } from "node:assert/strict";
import { CheckoutHandler } from "./checkout_handler";
import { MockPaymentGateway } from "./payment_gateway";
import type { CheckoutRequest } from "./types";

async function runConcurrencyTests(): Promise<void> {
  console.log("============================================================");
  console.log(" Easy Rent Bali — Checkout Concurrency & Idempotency Tests");
  console.log("============================================================\n");

  // TEST 1: 5 Simultaneous Competing Requests for car_avanza_04
  console.log("[TEST 1] Firing 5 simultaneous requests for 'car_avanza_04'...");

  const gateway1 = new MockPaymentGateway(50);
  const handler1 = new CheckoutHandler(gateway1);

  const competingRequests: CheckoutRequest[] = [
    {
      booking_id: "erb_kuta_9941",
      vehicle_id: "car_avanza_04",
      customer_id: "cust_foreign_881",
      amount_idr: 450_000,
      idempotency_key: "idem_kuta_9941_attempt_1",
    },
    {
      booking_id: "erb_kuta_9942",
      vehicle_id: "car_avanza_04",
      customer_id: "cust_foreign_882",
      amount_idr: 450_000,
      idempotency_key: "idem_kuta_9942_attempt_1",
    },
    {
      booking_id: "erb_kuta_9943",
      vehicle_id: "car_avanza_04",
      customer_id: "cust_foreign_883",
      amount_idr: 450_000,
      idempotency_key: "idem_kuta_9943_attempt_1",
    },
    {
      booking_id: "erb_kuta_9944",
      vehicle_id: "car_avanza_04",
      customer_id: "cust_foreign_884",
      amount_idr: 450_000,
      idempotency_key: "idem_kuta_9944_attempt_1",
    },
    {
      booking_id: "erb_kuta_9945",
      vehicle_id: "car_avanza_04",
      customer_id: "cust_foreign_885",
      amount_idr: 450_000,
      idempotency_key: "idem_kuta_9945_attempt_1",
    },
  ];

  const results1 = await Promise.all(
    competingRequests.map((req) => handler1.processCheckout(req)),
  );

  results1.forEach((res, idx) => {
    console.log(
      `  -> Request #${idx + 1} (${competingRequests[idx].booking_id}): HTTP ${res.status} | ${res.code}`,
    );
  });

  const successes1 = results1.filter((r) => r.status === 201);
  const conflicts1 = results1.filter((r) => r.status === 409);

  strictEqual(
    successes1.length,
    1,
    "Expected exactly 1 successful checkout (201)",
  );
  strictEqual(
    conflicts1.length,
    4,
    "Expected exactly 4 graceful conflicts (409)",
  );
  strictEqual(
    gateway1.getTotalCaptures(),
    1,
    "Expected exactly 1 payment capture",
  );

  const winner = successes1[0];
  ok(winner.data, "Winner response must contain reservation data");
  console.log(
    `  [PASS] 1 success (${winner.data.booking_id}), 4 x 409 Conflict, total captures = ${gateway1.getTotalCaptures()}\n`,
  );

  // TEST 2: Delayed Idempotency Replay (WAN2 Dropped HTTP Response)
  console.log(
    "[TEST 2] Replaying winning request with same Idempotency-Key (WAN2 packet drop)...",
  );

  const winningRequest = competingRequests.find(
    (r) => r.booking_id === winner.data?.booking_id,
  );
  ok(winningRequest, "Winning request must exist");

  const replayResult = await handler1.processCheckout(winningRequest);
  console.log(
    `  -> Replay Response: HTTP ${replayResult.status} | replay=${Boolean(replayResult.idempotent_replay)} | capture_id=${replayResult.data?.payment_capture_id}`,
  );

  strictEqual(
    replayResult.status,
    201,
    "Replay must return original 201 status",
  );
  strictEqual(replayResult.idempotent_replay, true, "Replay flag must be true");
  strictEqual(
    replayResult.data?.payment_capture_id,
    winner.data.payment_capture_id,
    "Replay must return identical payment_capture_id",
  );
  strictEqual(
    gateway1.getTotalCaptures(),
    1,
    "Replay must NOT trigger a second payment capture",
  );
  console.log(
    `  [PASS] Cached response returned; total captures still = ${gateway1.getTotalCaptures()}\n`,
  );

  // TEST 3: 5 Simultaneous Identical-Key Kiosk Retry Storm
  console.log(
    "[TEST 3] Firing 5 simultaneous retries with IDENTICAL Idempotency-Key...",
  );

  const gateway2 = new MockPaymentGateway(50);
  const handler2 = new CheckoutHandler(gateway2);

  const stormRequest: CheckoutRequest = {
    booking_id: "erb_kuta_9941",
    vehicle_id: "car_avanza_04",
    customer_id: "cust_foreign_881",
    amount_idr: 450_000,
    idempotency_key: "idem_kuta_9941_retry_storm",
  };

  const results3 = await Promise.all(
    Array.from({ length: 5 }, () => handler2.processCheckout(stormRequest)),
  );

  results3.forEach((res, idx) => {
    console.log(`  -> Retry #${idx + 1}: HTTP ${res.status} | ${res.code}`);
  });

  const successes3 = results3.filter((r) => r.status === 201);
  const conflicts3 = results3.filter((r) => r.status === 409);

  strictEqual(successes3.length, 1, "Expected 1 winner during retry storm");
  strictEqual(conflicts3.length, 4, "Expected 4 IN_PROGRESS 409 conflicts");
  strictEqual(
    gateway2.getTotalCaptures(),
    1,
    "Expected exactly 1 payment capture",
  );
  console.log(
    `  [PASS] 1 winner, 4 x 409 IDEMPOTENCY_IN_PROGRESS, total captures = ${gateway2.getTotalCaptures()}\n`,
  );

  console.log("============================================================");
  console.log(" ALL CONCURRENCY & IDEMPOTENCY ASSERTIONS PASSED (3/3)");
  console.log("============================================================");
}

runConcurrencyTests().catch((err) => {
  console.error("Concurrency test failed:", err);
  process.exitCode = 1;
});
