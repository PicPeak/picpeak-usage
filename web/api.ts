// One population's aggregate of each installation's latest report.
export interface Aggregate {
  schema_versions: Record<string, number>;
  installations: number;
  // null: fewer than min_group_size installations answered (participant view).
  inventory: Record<"galleries" | "photos", { total: number | null; reported: number }>;
  features: Record<string, { configured: number | null; used: number | null; reported: number; used_reported: number }>;
  versions: Record<string, number>;
  layouts: Record<string, number>;
  versions_reported: number;
  layouts_reported: number;
}
export interface Summary extends Aggregate {
  schema_version: string;
  // Installations whose latest report falls in the last window_days UTC days.
  active?: Aggregate & { since: string; window_days: number };
  schema_versions: Record<string, number>;
  installations: number;
  // null: fewer than min_group_size installations answered (participant view).
  inventory: Record<"galleries" | "photos", { total: number | null; reported: number }>;
  features: Record<string, { configured: number | null; used: number | null; reported: number; used_reported: number }>;
  versions: Record<string, number>;
  layouts: Record<string, number>;
  versions_reported: number;
  layouts_reported: number;
  history: { date: string; reports: number }[];
  // Participant view only; the maintainer summary is unfiltered.
  min_group_size?: number;
  suppressed?: Record<"versions" | "layouts" | "schema_versions", number>;
}
export interface Feedback {
  id: string;
  kind?: string;
  title: string;
  body: string;
  name: string;
  status: string;
  votes: number;
  voted: boolean;
  created_at: string;
  allow_public?: boolean;
  allow_marketing?: boolean;
  published?: boolean;
}
export interface ParticipantSession {
  installation_id: string;
  expires_at: string;
  requests: Feedback[];
  next: string | null;
}
export async function api<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string;
    signal?: AbortSignal;
    onPage?: (next: string | null) => void;
  } = {},
): Promise<T> {
  const response = await fetch(path, {
    method: options.method || "GET",
    signal: options.signal,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || "REQUEST_FAILED");
  options.signal?.throwIfAborted();
  options.onPage?.(response.headers.get("X-Next-Cursor"));
  return value;
}
/** UTC date (YYYY-MM-DD) and timestamp (YYYY-MM-DD HH:MM UTC): the portal
 *  speaks in UTC days, so dates are shown the same way everywhere. */
export const day = (iso: string) => iso.slice(0, 10);
export function stamp(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const s = d.toISOString();
  return `${s.slice(0, 10)} ${s.slice(11, 16)} UTC`;
}
/** Authenticated file download: fetch with the bearer credential, then save. */
export async function downloadWith(
  path: string,
  token: string,
  name: string,
  signal?: AbortSignal,
  body?: unknown,
) {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (!response.ok) throw new Error("REQUEST_FAILED");
  const blob = await response.blob();
  signal?.throwIfAborted();
  saveBlob(blob, name);
}
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function download(value: unknown, name: string) {
  saveBlob(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
    name,
  );
}
