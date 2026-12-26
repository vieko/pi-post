/**
 * The report a summoned worker owes its parent. A worker that ends its turn
 * without one gets a single reminder; if it stops again, its parent is told
 * and the registry record says so. One reminder only, so this cannot loop.
 */
export type ReportState = "expected" | "nudged" | "stalled" | "reported";
export type ReportAction = "none" | "nudge" | "notify";

export const REPORT_ENTRY = "pi-post-report";

export interface ReportData {
  state: ReportState;
  /** When the state was set, in ms. */
  at: number;
}

const STATES: readonly unknown[] = ["expected", "nudged", "stalled", "reported"];

/** The last persisted state, so a resume does not forget it. */
export function lastReport(
  entries: readonly { type: string; customType?: string; data?: unknown }[],
): ReportData | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.type !== "custom" || entry.customType !== REPORT_ENTRY) continue;
    const data = entry.data as Partial<ReportData> | null | undefined;
    if (STATES.includes(data?.state) && typeof data?.at === "number") return data as ReportData;
  }
  return undefined;
}

/** What a settled run means for the report. */
export function onSettled(
  state: ReportState | undefined,
  run: { aborted: boolean; failed: boolean; oneShot: boolean },
): { state: ReportState | undefined; action: ReportAction } {
  // The user stopped it on purpose.
  if (run.aborted || (state !== "expected" && state !== "nudged")) return { state, action: "none" };
  // A failed run cannot answer a reminder, and a one-shot process exits here.
  if (state === "expected" && !run.failed && !run.oneShot) return { state: "nudged", action: "nudge" };
  return { state: "stalled", action: "notify" };
}

/** The error of the last assistant message, when the run ended on one. */
export function runError(entries: readonly { type: string; message?: unknown }[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.type !== "message") continue;
    const message = entry.message as { role?: string; stopReason?: string; errorMessage?: string } | undefined;
    if (message?.role !== "assistant") continue;
    if (message.stopReason !== "error") return undefined;
    return (message.errorMessage ?? "unknown error").split("\n")[0]!.slice(0, 300);
  }
  return undefined;
}

export function nudgeText(parent: string): string {
  return [
    `pi-post: you ended your turn without a report to your summoner (${parent}).`,
    `If you are finished, blocked or giving up, send the report now with send_message to ${parent}.`,
    "If you wait for the user or for a background job, send one line that says so.",
    "This is the only reminder: if you stop again without a message, your summoner is told that you stalled.",
  ].join(" ");
}

export function stalledText(error: string | undefined, oneShot: boolean): string {
  const why = error
    ? `My run failed before I sent a report: ${error}`
    : oneShot
      ? "My one-shot run ended without a report."
      : "I stopped twice without a report, the second time after a reminder.";
  return `Automatic notice from pi-post, not written by the model. ${why} The work may be incomplete: read my transcript or worktree before you rely on it.`;
}
