import type {
  AlertSeverity,
  IncidentTag,
  TelemetryRecord,
  TriageFinding,
} from "./types";

const OFFLINE_THRESHOLD_SECONDS = 900; // 15 minutes
const LOW_BATTERY_THRESHOLD_VOLTS = 11.5;
const LOW_FUEL_THRESHOLD_PERCENT = 15;

/**
 * Evaluates all fleet telemetry rules independently (no mutually exclusive else-if)
 * so multi-symptom vehicles (e.g., iot_car_08 with low battery AND low fuel)
 * capture every root reason accurately.
 */
export function evaluateVehicle(vehicle: TelemetryRecord): TriageFinding {
  const tags: IncidentTag[] = [];
  const reasons: string[] = [];

  // Rule 1: CRITICAL_SECURITY_ALERT
  // Available car moving > 0 km/h OR located in any RESTRICTED zone
  const securityReasons: string[] = [];
  if (vehicle.status === "available" && vehicle.current_speed_kmh > 0) {
    securityReasons.push(
      `Available vehicle moving at ${vehicle.current_speed_kmh} km/h (unauthorized movement / potential theft)`,
    );
  }
  if (vehicle.current_location.zone.toUpperCase().includes("RESTRICTED")) {
    securityReasons.push(
      `Vehicle entered restricted geofence zone '${vehicle.current_location.zone}'`,
    );
  }
  if (securityReasons.length > 0) {
    tags.push("CRITICAL_SECURITY_ALERT");
    reasons.push(...securityReasons);
  }

  // Rule 2: OFFLINE_TELEMETRY_DROP
  // Active rented car silent for > 15 minutes (> 900 seconds)
  if (
    vehicle.status === "rented" &&
    vehicle.last_ping_seconds_ago > OFFLINE_THRESHOLD_SECONDS
  ) {
    const silentMinutes = (vehicle.last_ping_seconds_ago / 60).toFixed(1);
    tags.push("OFFLINE_TELEMETRY_DROP");
    reasons.push(
      `Active rented vehicle silent for ${vehicle.last_ping_seconds_ago}s (${silentMinutes} mins > 15 mins threshold)`,
    );
  }

  // Rule 3: MAINTENANCE_REQUIRED
  // Battery < 11.5V OR Fuel < 15% (both reasons recorded if both trigger)
  const maintenanceReasons: string[] = [];
  if (vehicle.battery_voltage < LOW_BATTERY_THRESHOLD_VOLTS) {
    maintenanceReasons.push(
      `Critical low battery voltage (${vehicle.battery_voltage}V < ${LOW_BATTERY_THRESHOLD_VOLTS}V threshold)`,
    );
  }
  if (vehicle.fuel_percent < LOW_FUEL_THRESHOLD_PERCENT) {
    maintenanceReasons.push(
      `Critical low fuel level (${vehicle.fuel_percent}% < ${LOW_FUEL_THRESHOLD_PERCENT}% threshold)`,
    );
  }
  if (maintenanceReasons.length > 0) {
    tags.push("MAINTENANCE_REQUIRED");
    reasons.push(...maintenanceReasons);
  }

  const healthy = tags.length === 0;
  const severity = healthy ? "OK" : resolveHighestSeverity(tags);

  return {
    vehicle,
    healthy,
    tags,
    severity,
    reasons,
  };
}

function resolveHighestSeverity(tags: IncidentTag[]): AlertSeverity {
  if (tags.includes("CRITICAL_SECURITY_ALERT")) return "P1_CRITICAL";
  if (tags.includes("OFFLINE_TELEMETRY_DROP")) return "P2_HIGH";
  return "P3_WARNING";
}

export function recommendedActionFor(tags: IncidentTag[]): string {
  const actions: string[] = [];

  if (tags.includes("CRITICAL_SECURITY_ALERT")) {
    actions.push(
      "Trigger immediate security escalation, verify GPS track, and contact Kuta Hub fleet ops / immobilizer protocol.",
    );
  }
  if (tags.includes("OFFLINE_TELEMETRY_DROP")) {
    actions.push(
      "Audit gateway gw_kuta_01 connectivity, query last cellular tower ping, and contact renter to confirm vehicle return.",
    );
  }
  if (tags.includes("MAINTENANCE_REQUIRED")) {
    actions.push(
      "Place vehicle on yard maintenance hold; dispatch technician for battery inspection/charging and refueling before next handover.",
    );
  }

  return actions.join(" ");
}
