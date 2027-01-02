import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";

export type WatchResult = {
  event: "needs_review" | "completed" | "failed" | "cancelled" | "not_found" | "unreachable";
  runId: string;
  status?: string;
  round?: number;
  failure?: string;
  ui?: string;
};

export type WatchOptions = { baseUrl: string; intervalMs?: number; maxFailures?: number };

export async function watchRun(
  runId: string, { baseUrl, intervalMs = 3000, maxFailures = 10 }: WatchOptions,
): Promise<WatchResult> {
  let failures = 0;
  while (true) {
    try {
      const response = await fetch(`${baseUrl}/api/research-room/v1/runs/${encodeURIComponent(runId)}`, {
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 404) return { event: "not_found", runId };
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const run = await response.json() as {
        status: string; needsReview: boolean; round?: number; failure?: string; links: { ui: string };
      };
      failures = 0;
      const result = { runId, status: run.status, round: run.round, ui: run.links.ui };
      if (run.needsReview) return { event: "needs_review", ...result };
      if (run.status === "COMPLETED") return { event: "completed", ...result };
      if (run.status === "CANCELLED" || run.status === "TERMINATED") return { event: "cancelled", ...result };
      if (run.status !== "RUNNING") return { event: "failed", ...result, failure: run.failure };
    } catch {
      if (++failures >= maxFailures) return { event: "unreachable", runId };
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [runId, baseUrl = `http://127.0.0.1:${process.env.PORT ?? 3000}`] = process.argv.slice(2);
  if (!runId || !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl)) {
    console.error("Usage: watch.js <run id> [http://127.0.0.1:<port>]");
    process.exit(2);
  }
  console.log(JSON.stringify(await watchRun(runId, { baseUrl })));
}
