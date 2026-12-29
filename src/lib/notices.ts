import type { Alert, Data } from "./types";
import { fmt, fmtDay, fmtMonth } from "./util";

export function alertText(d: Data, a: Alert): string {
  const pct = Math.floor((a.spent / a.limit_amount) * 100), left = fmt(a.limit_amount - a.spent), over = fmt(a.spent - a.limit_amount);
  if (!a.category_id) return a.threshold === 100 ? `You are ${over} over your whole ${fmtMonth(a.month)} budget` : `You have used ${pct}% of your whole ${fmtMonth(a.month)} budget, ${left} left`;
  const name = d.categories.find((c) => c.id === a.category_id)?.name ?? "A category";
  return a.threshold === 100 ? `${name} is ${over} over budget` : `${name} has used ${pct}% of its budget, ${left} left`;
}
/** What the bell lists: everything the user has not deleted, newest first. */
export const openAlerts = (d: Data) => d.alerts.filter((a) => !a.superseded && !a.dismissed_at).sort((a, b) => b.created_at.localeCompare(a.created_at) || b.threshold - a.threshold);

export const noticesOnHere = () => typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted";
/** Asks the browser for permission. Returns what went wrong, or null when notifications are on. */
export async function askForNotices(): Promise<string | null> {
  if (!("Notification" in window)) return "This browser cannot show notifications. They still appear under the bell in Veyra.";
  return (await Notification.requestPermission()) === "granted" ? null : "Notifications are blocked in your browser settings. They still appear under the bell in Veyra.";
}
export async function browserNotice(d: Data, a: Alert) {
  if (!noticesOnHere()) return;
  const opts = { body: `${fmt(a.spent)} spent of ${fmt(a.limit_amount)}. Records up to ${fmtDay(a.data_as_of)}.`, tag: a.id, icon: "/icon.svg" };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(alertText(d, a), opts);
    else new Notification(alertText(d, a), opts);
  } catch { /* the notification is still in the app */ }
}
