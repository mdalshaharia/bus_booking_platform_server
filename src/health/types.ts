export type DependencyState = "up" | "down";

export interface DependencyHealth {
  status: DependencyState;
  latencyMs?: number;
}

export interface HealthReport {
  status: "ok" | "degraded";
  service: string;
  uptimeSeconds: number;
  timestamp: string;
  dependencies: {
    mongodb: DependencyHealth;
    redis: DependencyHealth;
  };
}
