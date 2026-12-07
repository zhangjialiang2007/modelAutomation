/** Browser helpers: keep scheduler slot while tab open; free on close. */

const SUPPRESS_LEAVE_KEY = "opc-suppress-scheduler-leave";

/** Skip next leave beacon (e.g. navigating to Father waiting page after queued). */
export function suppressNextSchedulerLeave(taskId?: string | null): void {
  const id = String(taskId || "").trim();
  if (!id) return;
  try {
    sessionStorage.setItem(SUPPRESS_LEAVE_KEY, id);
  } catch {
    /* ignore */
  }
}

function consumeSuppressLeave(taskId?: string | null): boolean {
  const id = String(taskId || "").trim();
  try {
    const v = sessionStorage.getItem(SUPPRESS_LEAVE_KEY);
    if (!v) return false;
    if (id && v !== id) return false;
    sessionStorage.removeItem(SUPPRESS_LEAVE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function beaconSchedulerLeave(taskId?: string | null): void {
  const id = String(taskId || "").trim();
  if (consumeSuppressLeave(id || null)) return;
  const body = JSON.stringify(id ? { taskId: id } : {});
  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon(
        "/api/opc/scheduler/leave",
        new Blob([body], { type: "application/json" }),
      );
      return;
    }
  } catch {
    /* fall through */
  }
  void fetch("/api/opc/scheduler/leave", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: true,
  }).catch(() => undefined);
}

export function pingSchedulerPresence(taskId?: string | null): void {
  const id = String(taskId || "").trim();
  void fetch("/api/opc/scheduler/presence", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(id ? { taskId: id } : {}),
  }).catch(() => undefined);
}
