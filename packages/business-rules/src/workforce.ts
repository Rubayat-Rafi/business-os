export interface WorkforceEventRecord {
  id: string;
  eventType: "clock_in" | "clock_out" | "break_start" | "break_end";
  eventTimeUtc: Date;
}

export interface WorkforceAggregationResult {
  workedMinutes: number;
  breakMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  hasMissedCheckout: boolean;
  warnings: string[];
}

export function aggregateWorkforceMinutes(
  events: WorkforceEventRecord[],
  weeklyOvertimeThresholdMinutes = 2400,
): WorkforceAggregationResult {
  const sorted = [...events].sort((a, b) => a.eventTimeUtc.getTime() - b.eventTimeUtc.getTime());

  let activeClockIn: Date | null = null;
  let activeBreakStart: Date | null = null;
  let grossShiftMinutes = 0;
  let breakMinutes = 0;
  let hasMissedCheckout = false;
  const warnings: string[] = [];

  for (const ev of sorted) {
    switch (ev.eventType) {
      case "clock_in": {
        if (activeClockIn) {
          hasMissedCheckout = true;
          warnings.push(`Duplicate clock_in encountered at ${ev.eventTimeUtc.toISOString()} before prior clock_out`);
        } else {
          activeClockIn = ev.eventTimeUtc;
        }
        break;
      }
      case "break_start": {
        if (!activeClockIn) {
          warnings.push(`break_start without active clock_in at ${ev.eventTimeUtc.toISOString()}`);
        } else if (!activeBreakStart) {
          activeBreakStart = ev.eventTimeUtc;
        }
        break;
      }
      case "break_end": {
        if (activeBreakStart) {
          const mins = Math.max(0, Math.round((ev.eventTimeUtc.getTime() - activeBreakStart.getTime()) / 60_000));
          breakMinutes += mins;
          activeBreakStart = null;
        } else {
          warnings.push(`break_end without active break_start at ${ev.eventTimeUtc.toISOString()}`);
        }
        break;
      }
      case "clock_out": {
        if (activeBreakStart) {
          const mins = Math.max(0, Math.round((ev.eventTimeUtc.getTime() - activeBreakStart.getTime()) / 60_000));
          breakMinutes += mins;
          activeBreakStart = null;
        }
        if (activeClockIn) {
          const mins = Math.max(0, Math.round((ev.eventTimeUtc.getTime() - activeClockIn.getTime()) / 60_000));
          grossShiftMinutes += mins;
          activeClockIn = null;
        } else {
          warnings.push(`clock_out without active clock_in at ${ev.eventTimeUtc.toISOString()}`);
        }
        break;
      }
    }
  }

  if (activeClockIn) {
    hasMissedCheckout = true;
    warnings.push("Open shift has no clock_out event yet (missed checkout / active shift).");
  }

  const workedMinutes = Math.max(0, grossShiftMinutes - breakMinutes);
  const regularMinutes = Math.min(workedMinutes, weeklyOvertimeThresholdMinutes);
  const overtimeMinutes = Math.max(0, workedMinutes - weeklyOvertimeThresholdMinutes);

  return {
    workedMinutes,
    breakMinutes,
    regularMinutes,
    overtimeMinutes,
    hasMissedCheckout,
    warnings,
  };
}
