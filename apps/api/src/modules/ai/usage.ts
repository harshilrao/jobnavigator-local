import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose, { Schema, Types } from 'mongoose';
import { z } from 'zod';
import type { UsageSummary } from '@jobnavigator/shared';

// Only opaque account IDs and fixed feature names cross the async boundary.
const context = new AsyncLocalStorage<{ owner: string; feature: string }>();
export function withUsage<T>(owner: string, feature: string, fn: () => T) {
  return context.run({ owner, feature }, fn);
}

const schema = new Schema({
  ownerId: { type: Schema.Types.ObjectId, required: true },
  at: { type: Date, required: true, expires: 90 * 86400 },
  feature: String, provider: String, model: String, requested: String,
  input: Number, output: Number, cached: Number, usd: Number,
  durationMs: Number, success: Boolean, fallback: Boolean,
}, { versionKey: false });
schema.index({ ownerId: 1, at: -1 });
export const UsageEvent = mongoose.model('AiUsageEvent', schema);

const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
const money = z.number().finite().nonnegative();
const rates = z.record(z.object({ input: money, output: money, cached: money.optional(), write: money.optional() }));
function readRates() {
  try { return rates.parse(JSON.parse(process.env.AI_PRICES_USD || '{}')); }
  catch { process.emitWarning('Ignoring invalid AI_PRICES_USD configuration.', 'JobNavigatorUsage'); return {}; }
}
const prices: z.infer<typeof rates> = readRates();

type Meter = { input?: number; output?: number; cached?: number; write?: number; reported?: number; actual?: string };
export function readUsage(usage: Record<string, unknown> = {}, actual?: string): Meter {
  const details = (usage?.input_tokens_details ?? usage?.prompt_tokens_details) as { cached_tokens?: number } | undefined;
  const read = count(usage?.cacheReadTokens);
  const write = count(usage?.cacheWriteTokens);
  const input = count(usage?.input_tokens ?? usage?.prompt_tokens ?? usage?.inputTokens);
  return {
    // Anthropic's input count excludes the cached and cache-creation tokens.
    input: input == null ? undefined : input + (read ?? 0) + (write ?? 0),
    output: count(usage?.output_tokens ?? usage?.completion_tokens ?? usage?.outputTokens),
    cached: count(details?.cached_tokens) ?? read, write,
    reported: money.safeParse(usage?.cost).data,
    actual: typeof actual === 'string' && /^[a-zA-Z0-9._:/-]{1,180}$/.test(actual) ? actual : undefined,
  };
}
export function estimatedUsd(provider: string, model: string, meter: Meter, table = prices) {
  if (provider === 'chatgpt') return null; // Subscription usage has no public per-token dollar conversion.
  if (meter.reported != null) return meter.reported;
  if ((provider === 'ollama' || (provider === 'fcc' && model.startsWith('ollama/'))) && !/cloud/i.test(model)) return 0;
  const rate = table[provider + '/' + model];
  const { input, output, cached = 0, write = 0 } = meter;
  if (!rate || input == null || output == null || cached + write > input) return null;
  return ((input - cached - write) * rate.input + output * rate.output +
    cached * (rate.cached ?? rate.input) + write * (rate.write ?? rate.input)) / 1e6;
}

let warnedAboutStorage = false;
export async function metered<T>(provider: string, requested: string, feature: string | undefined, fallback: boolean,
  run: (report: (meter: Meter) => void) => Promise<T>): Promise<T> {
  const account = context.getStore();
  if (!account || mongoose.connection.readyState !== 1) return run(() => {});
  const start = Date.now();
  let success = false;
  let meter: Meter = {};
  try {
    const result = await run(value => { meter = value; });
    success = true;
    return result;
  } finally {
    const model = meter.actual ?? requested;
    // Never persist prompts, responses, URLs, credentials or exception text.
    const entry = { ownerId: account.owner, at: new Date(start), provider, model, requested,
      feature: feature ?? account.feature, durationMs: Date.now() - start, success, fallback,
      input: meter.input, output: meter.output, cached: meter.cached, usd: estimatedUsd(provider, model, meter) };
    try {
      await UsageEvent.collection.insertOne({ ...entry, ownerId: new Types.ObjectId(account.owner) }, { timeoutMS: 1200 });
      warnedAboutStorage = false;
    } catch {
      if (!warnedAboutStorage) process.emitWarning('Could not save AI usage. Totals may be incomplete.', 'JobNavigatorUsage');
      warnedAboutStorage = true;
    }
  }
}

const totals = {
  calls: { $sum: 1 }, failures: { $sum: { $cond: ['$success', 0, 1] } },
  fallbacks: { $sum: { $cond: ['$fallback', 1, 0] } },
  input: { $sum: '$input' }, output: { $sum: '$output' }, cached: { $sum: '$cached' },
  usd: { $sum: '$usd' }, unpriced: { $sum: { $cond: [{ $isNumber: '$usd' }, 0, 1] } },
  unmetered: { $sum: { $cond: [{ $and: [{ $isNumber: '$input' }, { $isNumber: '$output' }] }, 0, 1] } },
  latency: { $avg: '$durationMs' },
};
export async function usageSummary(owner: string, days: number): Promise<UsageSummary> {
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  since.setUTCDate(since.getUTCDate() - days + 1);
  const [data] = await UsageEvent.aggregate([
    { $match: { ownerId: new Types.ObjectId(owner), at: { $gte: since } } },
    { $sort: { at: -1 } },
    { $facet: {
      totals: [{ $group: { _id: null, ...totals } }, { $unset: '_id' }],
      models: [{ $group: { _id: { provider: '$provider', model: '$model' }, ...totals } },
        { $sort: { calls: -1 } }, { $set: { model: '$_id.model', provider: '$_id.provider' } }, { $unset: '_id' }],
      daily: [{ $group: { _id: { $dateToString: { date: '$at', format: '%Y-%m-%d' } }, ...totals } }, { $sort: { _id: 1 } }],
      recent: [{ $limit: 20 }, { $unset: ['_id', 'ownerId'] }],
    } },
  ]);
  return { ...data, days, totals: data.totals[0] ?? null };
}
