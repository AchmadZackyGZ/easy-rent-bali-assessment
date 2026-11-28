import { randomUUID } from "node:crypto";
import type { PaymentCaptureEntry, PaymentCaptureResult } from "./types";

/**
 * Deterministic mock payment gateway simulating slow WAN2 cellular latency.
 * Counts every capture call to prove zero duplicate credit card captures.
 */
export class MockPaymentGateway {
  private totalCaptures = 0;
  private readonly captureHistory: PaymentCaptureEntry[] = [];

  constructor(private readonly simulatedLatencyMs = 40) {}

  public async capture(
    idempotencyKey: string,
    amountIdr: number,
    bookingId: string,
  ): Promise<PaymentCaptureResult> {
    await new Promise<void>((resolve) =>
      setTimeout(resolve, this.simulatedLatencyMs),
    );

    this.totalCaptures += 1;
    const captureId = `pay_cap_${randomUUID().slice(0, 8)}`;
    this.captureHistory.push({
      captureId,
      idempotencyKey,
      bookingId,
      amountIdr,
    });

    return {
      captureId,
      capturedAt: new Date().toISOString(),
    };
  }

  public getTotalCaptures(): number {
    return this.totalCaptures;
  }

  public getCaptureHistory(): ReadonlyArray<PaymentCaptureEntry> {
    return this.captureHistory;
  }
}
