import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { recommendedActionFor, runTriage } from "./triage_engine";
import type {
  AlertSeverity,
  DispatchRecord,
  IncidentReconciliationReport,
  IncidentTag,
  RetryAttemptLog,
  StructuredAlertPayload,
  TriageFinding,
} from "./types";

export const DEFAULT_OUTPUT_PATH = resolve(
  process.cwd(),
  "output/incident_reconciliation.json",
);

export interface RetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

/**
 * Computes Exponential Backoff with Equal Jitter to avoid retry thundering herds
 * over unstable WAN2 cellular uplinks:
 *   exponential = min(maxDelayMs, baseDelayMs * 2^(attempt - 1))
 *   delay       = (exponential / 2) + random(0, exponential / 2)
 */
export function calculateBackoffWithJitter(
  attempt: number,
  policy: RetryPolicy,
): number {
  const exponential = Math.min(
    policy.maxDelayMs,
    policy.baseDelayMs * Math.pow(2, attempt - 1),
  );
  const half = exponential / 2;
  const jitter = Math.random() * half;
  return Math.round(half + jitter);
}

/**
 * Deterministic WAN2 cellular packet-loss simulator.
 * Fails a controlled number of initial attempts per alert to prove exponential
 * backoff + jitter recovery consistently across every test run.
 */
class SimulatedWan2Transport {
  private readonly failuresRemaining = new Map<string, number>();

  constructor(transientFailurePlan: Record<string, number>) {
    for (const [deviceId, failures] of Object.entries(transientFailurePlan)) {
      this.failuresRemaining.set(deviceId, failures);
    }
  }

  public async send(alert: StructuredAlertPayload): Promise<void> {
    const remaining = this.failuresRemaining.get(alert.device_id) ?? 0;
    if (remaining > 0) {
      this.failuresRemaining.set(alert.device_id, remaining - 1);
      throw new Error(
        `ETIMEDOUT: Simulated WAN2 cellular packet drop (18% loss) dispatching ${alert.device_id}`,
      );
    }
  }
}

export function formatAlertPayload(
  finding: TriageFinding,
): StructuredAlertPayload {
  const { vehicle, tags, reasons, severity } = finding;

  return {
    alert_id: `alt_${randomUUID().slice(0, 8)}`,
    generated_at: new Date().toISOString(),
    gateway_id: vehicle.gateway_id,
    device_id: vehicle.device_id,
    plate: vehicle.plate,
    model: vehicle.model,
    severity: severity as AlertSeverity,
    tags,
    reasons,
    recommended_action: recommendedActionFor(tags),
    telemetry_snapshot: {
      status: vehicle.status,
      current_speed_kmh: vehicle.current_speed_kmh,
      zone: vehicle.current_location.zone,
      battery_voltage: vehicle.battery_voltage,
      fuel_percent: vehicle.fuel_percent,
      last_ping_seconds_ago: vehicle.last_ping_seconds_ago,
    },
  };
}

export class ResilientAlertDispatcher {
  constructor(
    private readonly transport: SimulatedWan2Transport,
    private readonly policy: RetryPolicy = {
      maxRetries: 5,
      baseDelayMs: 100,
      maxDelayMs: 1_600,
    },
  ) {}

  public async dispatch(
    alert: StructuredAlertPayload,
  ): Promise<DispatchRecord> {
    const attemptLogs: RetryAttemptLog[] = [];

    for (let attempt = 1; attempt <= this.policy.maxRetries; attempt++) {
      try {
        await this.transport.send(alert);
        attemptLogs.push({
          attempt,
          timestamp: new Date().toISOString(),
          status: "DELIVERED",
        });

        console.log(
          `  [DELIVERED] ${alert.device_id} (${alert.tags.join(", ")}) on attempt #${attempt}`,
        );

        return {
          alert,
          delivery_status: "DELIVERED",
          total_attempts: attempt,
          attempt_logs: attemptLogs,
        };
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Unknown transport error";
        const isLastAttempt = attempt === this.policy.maxRetries;
        const delayMs = isLastAttempt
          ? undefined
          : calculateBackoffWithJitter(attempt, this.policy);

        attemptLogs.push({
          attempt,
          timestamp: new Date().toISOString(),
          status: "FAILED",
          error: errorMessage,
          backoff_delay_ms: delayMs,
        });

        if (delayMs !== undefined) {
          console.log(
            `  [RETRY]     ${alert.device_id} attempt #${attempt} failed -> backoff+jitter ${delayMs}ms`,
          );
          await new Promise<void>((resolveDelay) =>
            setTimeout(resolveDelay, delayMs),
          );
        }
      }
    }

    console.error(
      `  [DEAD_LETTER] ${alert.device_id} exhausted all ${this.policy.maxRetries} retry attempts`,
    );

    return {
      alert,
      delivery_status: "DEAD_LETTER",
      total_attempts: this.policy.maxRetries,
      attempt_logs: attemptLogs,
    };
  }
}

export async function runReconciliationPipeline(
  outputPath: string = DEFAULT_OUTPUT_PATH,
): Promise<IncidentReconciliationReport> {
  const triage = runTriage();
  const incidentFindings = triage.findings.filter((f) => !f.healthy);

  // Deterministic transient WAN2 drop simulation across flagged vehicles
  const transport = new SimulatedWan2Transport({
    iot_car_02: 2,
    iot_car_03: 1,
    iot_car_04: 0,
    iot_car_05: 2,
    iot_car_06: 1,
    iot_car_08: 1,
  });

  const dispatcher = new ResilientAlertDispatcher(transport);
  const dispatched: DispatchRecord[] = [];

  for (const finding of incidentFindings) {
    const payload = formatAlertPayload(finding);
    const record = await dispatcher.dispatch(payload);
    dispatched.push(record);
  }

  const byTag: Record<IncidentTag, number> = {
    CRITICAL_SECURITY_ALERT: 0,
    OFFLINE_TELEMETRY_DROP: 0,
    MAINTENANCE_REQUIRED: 0,
  };

  for (const record of dispatched) {
    for (const tag of record.alert.tags) {
      byTag[tag] += 1;
    }
  }

  const report: IncidentReconciliationReport = {
    reconciliation_id: `rec_kuta_${randomUUID().slice(0, 8)}`,
    generated_at: new Date().toISOString(),
    incident_context: "The Kuta Sunset Outage — Peak Turnover 18:30 WITA",
    gateway_id: "gw_kuta_01",
    summary: {
      total_vehicles: triage.total_vehicles,
      healthy_vehicles: triage.healthy_count,
      flagged_incidents: triage.incident_count,
      delivered_alerts: dispatched.filter(
        (d) => d.delivery_status === "DELIVERED",
      ).length,
      dead_letter_alerts: dispatched.filter(
        (d) => d.delivery_status === "DEAD_LETTER",
      ).length,
      by_tag: byTag,
    },
    healthy_device_ids: triage.healthy_vehicles,
    dispatched_incidents: dispatched,
  };

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, JSON.stringify(report, null, 2), "utf-8");

  return report;
}

// Standalone execution: npm run run:dispatch
if (require.main === module) {
  console.log("============================================================");
  console.log(" Easy Rent Bali — Resilient Alert Dispatcher & Reconciliation");
  console.log("============================================================\n");

  runReconciliationPipeline()
    .then((report) => {
      console.log(
        "\n============================================================",
      );
      console.log(
        " Reconciliation Exported -> output/incident_reconciliation.json",
      );
      console.log(
        ` Summary: ${report.summary.total_vehicles} total | ${report.summary.healthy_vehicles} healthy | ${report.summary.flagged_incidents} incidents | ${report.summary.delivered_alerts} delivered`,
      );
      console.log(
        "============================================================",
      );
    })
    .catch((err) => {
      console.error("Dispatcher pipeline failed:", err);
      process.exitCode = 1;
    });
}
