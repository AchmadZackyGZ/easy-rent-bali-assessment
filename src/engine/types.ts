export type VehicleStatus = "rented" | "available";

export interface TelemetryRecord {
  device_id: string;
  plate: string;
  model: string;
  status: VehicleStatus;
  current_speed_kmh: number;
  current_location: {
    zone: string;
  };
  battery_voltage: number;
  fuel_percent: number;
  last_ping_seconds_ago: number;
  gateway_id: string;
}

export type IncidentTag =
  | "CRITICAL_SECURITY_ALERT"
  | "OFFLINE_TELEMETRY_DROP"
  | "MAINTENANCE_REQUIRED";

export type AlertSeverity = "P1_CRITICAL" | "P2_HIGH" | "P3_WARNING";

export interface TriageFinding {
  vehicle: TelemetryRecord;
  healthy: boolean;
  tags: IncidentTag[];
  severity: AlertSeverity | "OK";
  reasons: string[];
}

export interface TriageSummary {
  evaluated_at: string;
  source_file: string;
  total_vehicles: number;
  healthy_count: number;
  incident_count: number;
  healthy_vehicles: string[];
  findings: TriageFinding[];
}

export interface StructuredAlertPayload {
  alert_id: string;
  generated_at: string;
  gateway_id: string;
  device_id: string;
  plate: string;
  model: string;
  severity: AlertSeverity;
  tags: IncidentTag[];
  reasons: string[];
  recommended_action: string;
  telemetry_snapshot: {
    status: VehicleStatus;
    current_speed_kmh: number;
    zone: string;
    battery_voltage: number;
    fuel_percent: number;
    last_ping_seconds_ago: number;
  };
}

export interface RetryAttemptLog {
  attempt: number;
  timestamp: string;
  status: "FAILED" | "DELIVERED";
  error?: string;
  backoff_delay_ms?: number;
}

export interface DispatchRecord {
  alert: StructuredAlertPayload;
  delivery_status: "DELIVERED" | "DEAD_LETTER";
  total_attempts: number;
  attempt_logs: RetryAttemptLog[];
}

export interface IncidentReconciliationReport {
  reconciliation_id: string;
  generated_at: string;
  incident_context: string;
  gateway_id: string;
  summary: {
    total_vehicles: number;
    healthy_vehicles: number;
    flagged_incidents: number;
    delivered_alerts: number;
    dead_letter_alerts: number;
    by_tag: Record<IncidentTag, number>;
  };
  healthy_device_ids: string[];
  dispatched_incidents: DispatchRecord[];
}
