// Harness-neutral usage accounting. Imported by workflow code and the browser, so keep it dependency-free.

export type Usage = {
  /** Model calls the harness reported. */
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Amount per billing unit, as named by the harness. Different units are never added together. */
  costs: Record<string, number>;
  /** Calls or attempts whose cost is unknown. Above zero, `costs` is only a lower bound. */
  unpriced: number;
};

export type CallUsage = { inputTokens?: number; outputTokens?: number; cost?: { amount: number; unit: string } };

export const emptyUsage = (): Usage => ({ calls: 0, inputTokens: 0, outputTokens: 0, costs: {}, unpriced: 0 });

export function addUsage(total: Usage, more: Usage): Usage {
  const costs = { ...total.costs };
  for (const [unit, amount] of Object.entries(more.costs)) costs[unit] = (costs[unit] ?? 0) + amount;
  return {
    calls: total.calls + more.calls,
    inputTokens: total.inputTokens + more.inputTokens,
    outputTokens: total.outputTokens + more.outputTokens,
    costs,
    unpriced: total.unpriced + more.unpriced,
  };
}

const count = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

export function callUsage({ inputTokens, outputTokens, cost }: CallUsage): Usage {
  const priced = !!cost && count(cost.amount) && !!cost.unit;
  return {
    calls: 1,
    inputTokens: count(inputTokens) ? inputTokens : 0,
    outputTokens: count(outputTokens) ? outputTokens : 0,
    costs: priced ? { [cost.unit]: cost.amount } : {},
    unpriced: priced ? 0 : 1,
  };
}

export function isUsage(value: unknown): value is Usage {
  const usage = value as Usage | undefined;
  return !!usage && count(usage.calls) && count(usage.inputTokens) && count(usage.outputTokens) &&
    count(usage.unpriced) && typeof usage.costs === "object" && usage.costs !== null &&
    Object.values(usage.costs).every(count);
}

export function formatAmount(amount: number): string {
  return amount.toLocaleString("en-US", amount >= 1 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 3 });
}

export function formatCost({ costs, unpriced }: Pick<Usage, "costs" | "unpriced">): string {
  const amounts = Object.entries(costs).map(([unit, amount]) => `${formatAmount(amount)} ${unit}`).join(" + ");
  if (!amounts) return "Cost unavailable";
  return unpriced ? `At least ${amounts}` : amounts;
}
