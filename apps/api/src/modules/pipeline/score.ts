// Priority score: decides the order of "What's next" and shows on each record.
// Inputs are Sam's: how long since the lead came in, deal value, bucket,
// how fast documents came back, and call attempts (which lower it).
export type ScoreInput = { days: number; value: number | null; bucket: string | null; docsReturnedDays: number | null; callAttempts: number };
export type Score = { age: number; value: number; bucket: number; docs: number; attempts: number; total: number };

const BUCKET: Record<string, number> = { 'Fast-Track': 30, 'Pre-Approval': 15, 'Early Stages': 5 };

export function score(r: ScoreInput): Score {
  const age = Math.min(Math.max(r.days, 0) * 2, 30);
  const value = r.value && r.value > 0 ? Math.round(Math.min(25, Math.max(0, (Math.log10(r.value) - 5.5) * 20))) : 0;
  const bucket = r.bucket ? BUCKET[r.bucket] ?? 0 : 0;
  const docs = r.docsReturnedDays == null ? 0 : r.docsReturnedDays <= 2 ? 15 : r.docsReturnedDays <= 5 ? 8 : 0;
  const attempts = 0 - Math.max(0, r.callAttempts - 1) * 5; // "0 -" avoids a negative zero
  return { age, value, bucket, docs, attempts, total: age + value + bucket + docs + attempts };
}
