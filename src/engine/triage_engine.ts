import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { evaluateVehicle } from "./rules";
import type { TelemetryRecord, TriageSummary } from "./types";

export * from "./types";
export { evaluateVehicle, recommendedActionFor } from "./rules";

export const DEFAULT_TELEMETRY_PATH = resolve(
  process.cwd(),
  "data/outage_telemetry.json",
);

export function loadTelemetry(
  filePath: string = DEFAULT_TELEMETRY_PATH,
): TelemetryRecord[] {
  const raw = readFileSync(filePath, "utf-8");
  const parsed: unknown = JSON.parse(raw);

  if (!Array.isArray(parsed)) {
    throw new Error(`Expected JSON array in telemetry dataset: ${filePath}`);
  }

  return parsed as TelemetryRecord[];
}

export function runTriage(
  filePath: string = DEFAULT_TELEMETRY_PATH,
): TriageSummary {
  const records = loadTelemetry(filePath);
  const findings = records.map((record) => evaluateVehicle(record));

  const healthyFindings = findings.filter((f) => f.healthy);
  const incidentFindings = findings.filter((f) => !f.healthy);

  return {
    evaluated_at: new Date().toISOString(),
    source_file: "data/outage_telemetry.json",
    total_vehicles: records.length,
    healthy_count: healthyFindings.length,
    incident_count: incidentFindings.length,
    healthy_vehicles: healthyFindings.map((f) => f.vehicle.device_id),
    findings,
  };
}

// Standalone execution: npm run run:triage
if (require.main === module) {
  const summary = runTriage();

  console.log("============================================================");
  console.log(" Easy Rent Bali — Fleet Telemetry Triage Engine");
  console.log("============================================================");
  console.log(
    `Evaluated: ${summary.total_vehicles} vehicles | Healthy: ${summary.healthy_count} | Incidents: ${summary.incident_count}\n`,
  );

  for (const finding of summary.findings) {
    const { device_id, plate, model } = finding.vehicle;
    if (finding.healthy) {
      console.log(`  [OK]       ${device_id} (${plate} - ${model})`);
    } else {
      console.log(
        `  [${finding.severity}] ${device_id} (${plate} - ${model}) -> ${finding.tags.join(", ")}`,
      );
      for (const reason of finding.reasons) {
        console.log(`               - ${reason}`);
      }
    }
  }
}
