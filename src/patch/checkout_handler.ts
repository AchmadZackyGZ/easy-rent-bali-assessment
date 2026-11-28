import { randomUUID } from "node:crypto";
import { AtomicLockManager } from "./lock_manager";
import { MockPaymentGateway } from "./payment_gateway";
import type {
  CheckoutRequest,
  CheckoutResponse,
  IdempotencyRecord,
  IdempotencyStatus,
  ReservationRecord,
} from "./types";

export * from "./types";
export { AtomicLockManager } from "./lock_manager";
export { MockPaymentGateway } from "./payment_gateway";

/**
 * Concurrency-safe, idempotent CheckoutHandler orchestrating:
 *   1. Synchronous idempotency key deduplication (IN_PROGRESS / COMPLETED / FAILED)
 *   2. Atomic per-vehicle lease locking with owner-verified finally release
 *   3. Hold-first -> Payment Capture -> Confirm workflow
 *   4. Graceful HTTP 409 Conflict responses under contention or retry storms
 */
export class CheckoutHandler {
  private readonly lockManager = new AtomicLockManager();
  private readonly idempotencyStore = new Map<string, IdempotencyRecord>();
  private readonly reservations = new Map<string, ReservationRecord>();

  constructor(
    private readonly paymentGateway: MockPaymentGateway,
    private readonly lockTtlMs = 10_000,
  ) {}

  public async processCheckout(
    req: CheckoutRequest,
  ): Promise<CheckoutResponse> {
    // Phase 0 (Synchronous): Idempotency deduplication before any await
    const dedupResponse = this.checkIdempotency(req);
    if (dedupResponse) {
      return dedupResponse;
    }

    const now = Date.now();
    this.idempotencyStore.set(req.idempotency_key, {
      key: req.idempotency_key,
      vehicle_id: req.vehicle_id,
      status: "IN_PROGRESS",
      created_at: now,
      updated_at: now,
    });

    // Phase 1 (Synchronous): Atomic per-vehicle lock
    const ownerToken = this.lockManager.acquire(req.vehicle_id, this.lockTtlMs);
    if (!ownerToken) {
      const conflictResp: CheckoutResponse = {
        status: 409,
        success: false,
        code: "VEHICLE_LOCK_CONTENTION",
        message: `Vehicle '${req.vehicle_id}' is currently locked by another active checkout transaction.`,
      };
      this.markIdempotency(req.idempotency_key, "FAILED", conflictResp);
      return conflictResp;
    }

    try {
      const existingReservation = this.reservations.get(req.vehicle_id);
      if (existingReservation) {
        const reservedResp: CheckoutResponse = {
          status: 409,
          success: false,
          code: "VEHICLE_ALREADY_RESERVED",
          message: `Vehicle '${req.vehicle_id}' is already ${existingReservation.status.toLowerCase()} under booking '${existingReservation.booking_id}'.`,
        };
        this.markIdempotency(req.idempotency_key, "FAILED", reservedResp);
        return reservedResp;
      }

      // Hold-first before external payment call
      const reservationId = `res_${randomUUID().slice(0, 8)}`;
      this.reservations.set(req.vehicle_id, {
        reservation_id: reservationId,
        booking_id: req.booking_id,
        vehicle_id: req.vehicle_id,
        customer_id: req.customer_id,
        status: "HELD",
        created_at: new Date().toISOString(),
      });

      // Phase 2 (Async): Idempotent payment capture
      const payment = await this.paymentGateway.capture(
        req.idempotency_key,
        req.amount_idr,
        req.booking_id,
      );

      // Phase 3: Confirm hold and persist idempotent result
      this.reservations.set(req.vehicle_id, {
        reservation_id: reservationId,
        booking_id: req.booking_id,
        vehicle_id: req.vehicle_id,
        customer_id: req.customer_id,
        status: "CONFIRMED",
        payment_capture_id: payment.captureId,
        created_at: new Date().toISOString(),
      });

      const successResp: CheckoutResponse = {
        status: 201,
        success: true,
        code: "RESERVATION_CONFIRMED",
        message: `Vehicle '${req.vehicle_id}' successfully reserved and payment captured.`,
        data: {
          reservation_id: reservationId,
          booking_id: req.booking_id,
          vehicle_id: req.vehicle_id,
          customer_id: req.customer_id,
          payment_capture_id: payment.captureId,
          captured_at: payment.capturedAt,
        },
      };

      this.markIdempotency(req.idempotency_key, "COMPLETED", successResp);
      return successResp;
    } catch (error) {
      this.releasePendingHold(req.vehicle_id, req.booking_id);

      const errorResp: CheckoutResponse = {
        status: 500,
        success: false,
        code: "PAYMENT_PROCESSING_ERROR",
        message:
          error instanceof Error
            ? error.message
            : "Unexpected checkout processing error.",
      };
      this.markIdempotency(req.idempotency_key, "FAILED", errorResp);
      return errorResp;
    } finally {
      this.lockManager.release(req.vehicle_id, ownerToken);
    }
  }

  public getReservation(vehicleId: string): ReservationRecord | undefined {
    return this.reservations.get(vehicleId);
  }

  private checkIdempotency(req: CheckoutRequest): CheckoutResponse | null {
    const existingKey = this.idempotencyStore.get(req.idempotency_key);
    if (!existingKey) return null;

    if (existingKey.vehicle_id !== req.vehicle_id) {
      return {
        status: 409,
        success: false,
        code: "IDEMPOTENCY_KEY_MISMATCH",
        message: `Idempotency key '${req.idempotency_key}' was already used for a different vehicle.`,
      };
    }

    if (existingKey.status === "COMPLETED" && existingKey.response) {
      return {
        ...existingKey.response,
        idempotent_replay: true,
      };
    }

    if (existingKey.status === "IN_PROGRESS") {
      return {
        status: 409,
        success: false,
        code: "IDEMPOTENCY_IN_PROGRESS",
        message: `Checkout request with key '${req.idempotency_key}' is already in progress.`,
      };
    }

    return null;
  }

  private releasePendingHold(vehicleId: string, bookingId: string): void {
    const current = this.reservations.get(vehicleId);
    if (
      current &&
      current.status === "HELD" &&
      current.booking_id === bookingId
    ) {
      this.reservations.delete(vehicleId);
    }
  }

  private markIdempotency(
    key: string,
    status: IdempotencyStatus,
    response: CheckoutResponse,
  ): void {
    const existing = this.idempotencyStore.get(key);
    if (!existing) return;

    this.idempotencyStore.set(key, {
      ...existing,
      status,
      response,
      updated_at: Date.now(),
    });
  }
}
