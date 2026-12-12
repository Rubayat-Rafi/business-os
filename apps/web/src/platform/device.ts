import { ApiError, apiRequest } from "../api.ts";

export type DevicePlatform = "web" | "capacitor_ios" | "capacitor_android";

export interface OfflineAttendancePunch {
  clientId: string;
  locationId: string;
  employeeId?: string;
  eventType: "clock_in" | "clock_out" | "break_start" | "break_end";
  capturedAtUtc: string;
  note?: string;
}

const OFFLINE_QUEUE_KEY = "businessos.offline_attendance_queue.v1";
const CONFIG_CACHE_KEY_PREFIX = "businessos.config_cache.v1.";

export function getDevicePlatform(): DevicePlatform {
  const win = typeof window !== "undefined" ? (window as unknown as { Capacitor?: { getPlatform?: () => string } }) : undefined;
  const native = win?.Capacitor?.getPlatform?.();
  if (native === "ios") return "capacitor_ios";
  if (native === "android") return "capacitor_android";
  return "web";
}

export function getQueuedAttendancePunches(): OfflineAttendancePunch[] {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineAttendancePunch[]) : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineAttendancePunch(punch: OfflineAttendancePunch): OfflineAttendancePunch[] {
  const current = getQueuedAttendancePunches();
  const next = [...current, punch];
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors cleanly
  }
  return next;
}

export async function flushOfflineAttendancePunches(
  token: string,
): Promise<{ synced: number; remaining: number; refused: string[] }> {
  const queue = getQueuedAttendancePunches();
  if (queue.length === 0) {
    return { synced: 0, remaining: 0, refused: [] };
  }

  const remaining: OfflineAttendancePunch[] = [];
  const refused: string[] = [];
  let synced = 0;

  for (const item of queue) {
    try {
      await apiRequest("/workforce/attendance/events", {
        token,
        method: "POST",
        body: {
          ...(item.employeeId ? { employeeId: item.employeeId } : {}),
          locationId: item.locationId,
          eventType: item.eventType,
          // The time the button was pressed, not the time the phone found a signal.
          eventTimeUtc: item.capturedAtUtc,
          deviceSource: "web_offline",
          clientEventId: item.clientId,
        },
      });
      synced += 1;
    } catch (err) {
      // The server answered no (for example, already clocked in): sending it again cannot help.
      // No connection, a server fault or an ended sign-in: keep it for the next try.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 401) {
        refused.push(err.message);
      } else {
        remaining.push(item);
      }
    }
  }

  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
  } catch {
    // ignore storage failure
  }
  return { synced, remaining: remaining.length, refused };
}

export function cacheReadOnlyMetadata(moduleKey: string, schema: unknown): void {
  try {
    localStorage.setItem(`${CONFIG_CACHE_KEY_PREFIX}${moduleKey}`, JSON.stringify(schema));
  } catch {
    // ignore quota limits
  }
}

export function loadCachedMetadata<T>(moduleKey: string): T | null {
  try {
    const raw = localStorage.getItem(`${CONFIG_CACHE_KEY_PREFIX}${moduleKey}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
