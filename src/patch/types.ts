export interface CheckoutRequest {
  booking_id: string;
  vehicle_id: string;
  customer_id: string;
  amount_idr: number;
  idempotency_key: string;
}

export interface CheckoutSuccessData {
  reservation_id: string;
  booking_id: string;
  vehicle_id: string;
  customer_id: string;
  payment_capture_id: string;
  captured_at: string;
}

export interface CheckoutResponse {
  status: 201 | 409 | 500;
  success: boolean;
  code: string;
  message: string;
  idempotent_replay?: boolean;
  data?: CheckoutSuccessData;
}

export type IdempotencyStatus = "IN_PROGRESS" | "COMPLETED" | "FAILED";

export interface IdempotencyRecord {
  key: string;
  vehicle_id: string;
  status: IdempotencyStatus;
  response?: CheckoutResponse;
  created_at: number;
  updated_at: number;
}

export interface LockEntry {
  ownerToken: string;
  expiresAt: number;
}

export interface ReservationRecord {
  reservation_id: string;
  booking_id: string;
  vehicle_id: string;
  customer_id: string;
  status: "HELD" | "CONFIRMED";
  payment_capture_id?: string;
  created_at: string;
}

export interface PaymentCaptureResult {
  captureId: string;
  capturedAt: string;
}

export interface PaymentCaptureEntry {
  captureId: string;
  idempotencyKey: string;
  bookingId: string;
  amountIdr: number;
}
