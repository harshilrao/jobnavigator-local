export interface UsageTotals {
  calls: number;
  failures: number;
  fallbacks: number;
  input: number;
  output: number;
  cached: number;
  usd: number;
  unpriced: number;
  unmetered: number;
  latency: number;
}

export interface UsageSummary {
  days: number;
  totals: UsageTotals | null;
  models: (UsageTotals & { provider: string; model: string })[];
  daily: (UsageTotals & { _id: string })[];
  recent: {
    at: string; feature: string; provider: string; requested: string; model: string;
    input?: number; output?: number; usd: number | null; durationMs: number; success: boolean; fallback: boolean;
  }[];
}
