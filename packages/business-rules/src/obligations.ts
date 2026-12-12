export const DEFAULT_RENEWAL_OFFSETS_DAYS = [90, 60, 30, 15, 7, 1] as const;
export const DEFAULT_BILL_OFFSETS_DAYS = [14, 7, 3, 1] as const;

export interface ScheduledReminderSpec {
  offsetDays: number;
  scheduledForUtc: Date;
  channel: "in_app" | "email";
  dedupeKey: string;
}

/**
 * Generates deduplicated reminder schedules for a verified obligation.
 * Never invents a deadline if targetDateUtc is null.
 */
export function buildReminderSchedule(params: {
  obligationId: string;
  targetDateUtc: Date | null;
  offsetsDays: number[];
  channels?: Array<"in_app" | "email">;
  versionTag?: string;
}): ScheduledReminderSpec[] {
  if (!params.targetDateUtc) {
    return [];
  }
  const channels = params.channels ?? ["in_app"];
  const dateStamp = params.targetDateUtc.toISOString().slice(0, 10);
  const tag = params.versionTag ?? dateStamp;
  const results: ScheduledReminderSpec[] = [];

  for (const offset of params.offsetsDays) {
    if (!Number.isInteger(offset) || offset < 0) continue;
    const scheduledForUtc = new Date(params.targetDateUtc.getTime() - offset * 86_400_000);
    for (const channel of channels) {
      results.push({
        offsetDays: offset,
        scheduledForUtc,
        channel,
        dedupeKey: `${params.obligationId}:${tag}:${offset}:${channel}`,
      });
    }
  }
  return results;
}
