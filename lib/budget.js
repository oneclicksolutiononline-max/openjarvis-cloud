// Spend accounting. Every Claude response is priced from its usage block and
// added to the day's total; turns are refused once a limit is reached.
import { config } from './config.js';

export function costOf(model, usage) {
  const cfg = config();
  const key = Object.keys(cfg.prices).find((k) => k !== 'default' && model.startsWith(k));
  const p = cfg.prices[key || 'default'];
  const tokens = (usage.input || 0) * p.in + (usage.output || 0) * p.out + (usage.cacheRead || 0) * p.cacheRead + (usage.cacheWrite || 0) * p.cacheWrite;
  return tokens / 1e6 + (usage.searches || 0) * cfg.searchUsdEach;
}

export function normaliseUsage(raw = {}) {
  return {
    input: raw.input_tokens || 0,
    output: raw.output_tokens || 0,
    cacheRead: raw.cache_read_input_tokens || 0,
    cacheWrite: raw.cache_creation_input_tokens || 0,
    searches: raw.server_tool_use?.web_search_requests || 0
  };
}

export async function record(store, model, rawUsage) {
  const usage = normaliseUsage(rawUsage);
  usage.usd = costOf(model, usage);
  await store.addUsage(model, usage);
  return usage;
}

export async function budgetStatus(store) {
  const { limits } = config();
  const totals = await store.usageTotals();
  const dayLeft = limits.dailyUsd - totals.dayUsd;
  const monthLeft = limits.monthlyUsd - totals.monthUsd;
  let blocked = null;
  if (monthLeft <= 0) blocked = 'monthly';
  else if (dayLeft <= 0) blocked = 'daily';
  return {
    ...totals, limits, blocked,
    // Past 80% of either limit the brain drops to the fast model to stretch the budget.
    economy: !blocked && (totals.dayUsd >= limits.dailyUsd * 0.8 || totals.monthUsd >= limits.monthlyUsd * 0.8)
  };
}
