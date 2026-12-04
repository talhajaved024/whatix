import { authorizedFetch } from "./auth.js";

// Bulk messages are what get WhatsApp numbers restricted, so one send reaches at
// most BULK_MAX people (the server enforces the same limit, backend broadcasts.js).
// More than 10 go through the server's queue: 10-15 at a time, 10-15 minutes apart.
export const BULK_MAX = 30;
export const QUEUED_FROM = 11;

// This WhatsApp number's bulk allowance today: {limit, used, remaining, resetAt, maxRecipients}.
// Both calls go to the open inbox (not global routes in auth.js).
export async function bulkAllowance(signal) {
  const response = await authorizedFetch("/api/broadcasts/allowance", {cache:"no-store", signal});
  if (!response.ok) throw new Error("Could not read today's bulk allowance.");
  return response.json();
}

// Which recipients have never written to this number: {neverMessaged, unknown}.
export async function checkRecipients(recipients, signal) {
  const response = await authorizedFetch("/api/broadcasts/check", {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({recipients}), signal
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || "Could not check the recipients.");
  return body;
}

// How long a queued send of `count` people takes at most, in words ("about 45 minutes").
export function bulkDuration(count) {
  if (count < QUEUED_FROM) return "at once";
  const pauses = Math.ceil(count / 10) - 1;           // batches of at least 10
  const minutes = pauses * 15;
  return "up to about " + (minutes < 60 ? minutes + " minutes" : Math.floor(minutes / 60) + " h " + (minutes % 60 ? minutes % 60 + " min" : "")).trim();
}

export const clockTime = at => new Date(at).toLocaleString([], {weekday:"short", hour:"2-digit", minute:"2-digit"});
