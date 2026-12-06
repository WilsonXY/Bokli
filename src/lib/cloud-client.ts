import { CLOUD_API_PREFIX, cloudOperations, type CloudMutation, type CloudOperation, type CloudOperationStatus, type CloudReads } from "./cloud-contract";
import type { ApiErrorPayload } from "./i18n";
import { CloudOutcomeUnknownError, sendCloudWrite } from "./cloud-write";

async function getJson<T>(url: string, headers?: HeadersInit): Promise<T> {
  const res = await fetch(url, { headers, cache: "no-store", credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { code: data.code });
  return data;
}

/**
 * How long a page read (first load, refresh, Retry, Month Close status
 * refresh) may take before the screen offers Retry. Generous enough for a
 * slow phone connection.
 */
export const READ_DEADLINE_MS = 15_000;

let identity: Promise<CloudReads["identity"]> | null = null;
/** The signed-in mapped user, fetched once per page load. */
export function cloudIdentity(): Promise<CloudReads["identity"]> {
  identity ??= getJson<CloudReads["identity"]>(`${CLOUD_API_PREFIX}/identity`).catch((err) => {
    identity = null;
    throw err;
  });
  return identity;
}

export function cloudRead<K extends Exclude<keyof CloudReads, "identity">>(page: K, query = ""): Promise<CloudReads[K]> {
  return getJson(`${CLOUD_API_PREFIX}/${page}${query}`);
}

type Route<Method, Page extends string> = Extract<CloudMutation, { method: Method; path: `${typeof CLOUD_API_PREFIX}/${Page}` }>;
interface Saves {
  "sheet.save": Route<"POST", "sheets">;
  "sheet.delete": Route<"DELETE", "sheets">;
  "expense.add": Route<"POST", "expenses">;
  "expense.delete": Route<"DELETE", "expenses">;
  "month.close": Route<"POST", "close">;
  "month.reopen": Route<"POST", "close/reopen">;
}
export type SaveInput<O extends CloudOperation> = Saves[O] extends { query: infer Q } ? Q : Saves[O] extends { body: infer B } ? B : never;
export type SaveOutcome<O extends CloudOperation> =
  | { saved: true; result: Saves[O]["result"] }
  /** Refused, or `outcomeUnknown`: saving the same input again is then safe. */
  | { saved: false; error: ApiErrorPayload };

const routes = Object.fromEntries(
  Object.entries(cloudOperations).map(([route, operation]) => [operation, route.split(" ")]),
) as Record<CloudOperation, [string, string]>;

// One key per unconfirmed save. Saving the same input again reuses its key, so a
// save whose reply was lost (dropped connection, reload, closed tab) is never
// stored twice; changed input is a new save with a new key. Unconfirmed saves are
// kept in browser storage for a day (one entry per key, so tabs and reloads
// don't erase each other's), and a reused key is checked with the server first.
// Saves that replace a record (a Daily Sheet's date, a Month Close's month) keep
// only the newest unconfirmed save per record: an older one must not answer for
// a later save of the same figures.
// Built for one tab at a time: two tabs share the storage without coordination.
// Known limits: when unsure, a stored key is reused (never double count). If
// storage cleanup fails after an OK reply, or an add that saved is still
// stored because its "last add" answer was never shown, one genuine identical
// repeat save within a day can be taken as a replay. A change made on another device
// between the two saves (an Admin reopening the month) is not seen: the save
// reports success, and the refreshed page shows the real state.
interface PendingSave { operation: CloudOperation; input: string; key: string; createdAt: number; reported?: boolean }
const PENDING_SAVES_KEY = "bokli.pendingSaves";
const LEGACY_EXPENSE_KEY = "bokli.pendingExpenseAdds";
const PENDING_SAVE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
let unstored: PendingSave[] = []; // only when browser storage failed
const settled = new Set<string>();

function parse(text: string | null | undefined): unknown[] {
  try {
    const value: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
function isPendingSave(v: Partial<PendingSave> | null): v is PendingSave {
  if (typeof v?.key !== "string" || v.key === "" || typeof v.input !== "string" || typeof v.createdAt !== "number" ||
    !Object.values(cloudOperations).includes(v.operation as CloudOperation)) return false;
  try {
    const input: unknown = JSON.parse(v.input);
    return typeof input === "object" && input !== null && !Array.isArray(input);
  } catch {
    return false;
  }
}
function load(now = Date.now()): PendingSave[] {
  let stored: unknown[] = [];
  try {
    const storage = window.localStorage;
    // Operating Expense adds left unconfirmed by the screen's older storage.
    const legacy = parse(storage.getItem(LEGACY_EXPENSE_KEY)).map((e) => {
      const { key, body, createdAt, reported } = (e ?? {}) as { key?: string; body?: string; createdAt?: number; reported?: boolean };
      return { operation: "expense.add", input: body, key, createdAt, reported };
    });
    stored = [...parse(storage.getItem(PENDING_SAVES_KEY)), ...legacy];
  } catch { /* Missing or blocked storage: only this page's saves are known. */ }
  const seen = new Set<string>();
  return [...stored, ...unstored].filter((e): e is PendingSave => {
    const keep = isPendingSave(e as Partial<PendingSave>) && now - (e as PendingSave).createdAt <= PENDING_SAVE_MAX_AGE_MS &&
      !settled.has((e as PendingSave).key) && !seen.has((e as PendingSave).key);
    if (keep) seen.add((e as PendingSave).key);
    return keep;
  });
}
function store(entries: PendingSave[]) {
  try {
    const storage = window.localStorage;
    if (entries.length) storage.setItem(PENDING_SAVES_KEY, JSON.stringify(entries));
    else storage.removeItem(PENDING_SAVES_KEY);
    storage.removeItem(LEGACY_EXPENSE_KEY);
    unstored = [];
  } catch {
    unstored = entries;
  }
}
/** The record a save replaces, or null for Operating Expense adds and deletes, which replace none. */
function record(operation: CloudOperation, input: string): string | null {
  const { date, month } = JSON.parse(input) as { date?: string; month?: string };
  if (operation === "sheet.save" || operation === "sheet.delete") return `sheet ${date}`;
  if (operation === "month.close" || operation === "month.reopen") return `month ${month}`;
  return null;
}

function settle(key: string) {
  settled.add(key);
  store(load());
}

// getRandomValues, unlike randomUUID, also works on a plain-http page.
function newKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function lookup(operation: CloudOperation, key: string, actor: string): Promise<CloudOperationStatus | null> {
  const url = new URL(`${CLOUD_API_PREFIX}/operations/status`, location.origin);
  url.searchParams.set("operation", operation);
  url.searchParams.set("operationId", key);
  try {
    const answer = await getJson<CloudOperationStatus>(url.href, { "X-Bokli-Actor-Id": actor });
    const result = answer?.saved === true ? answer.result : null;
    const valid = answer?.saved === false || (typeof result === "object" && result !== null && !Array.isArray(result));
    return valid ? answer : null;
  } catch {
    return null;
  }
}

const outcomeUnknown = { saved: false, error: { code: "outcomeUnknown", error: "Save outcome unknown" } } as const;

/**
 * The screens' one way to save: sends one Operation with the mapped actor and its
 * key, checks a save whose outcome was unknown before sending it again, and
 * retries once (sendCloudWrite). Never throws.
 */
export async function save<O extends CloudOperation>(operation: O, input: SaveInput<O>): Promise<SaveOutcome<O>> {
  try {
    const actor = String((await cloudIdentity()).id);
    const [method, page] = routes[operation];
    const body = JSON.stringify(input);
    const now = Date.now();
    const entries = load(now);
    const prior = entries.find((e) => e.operation === operation && e.input === body);
    const key = prior?.key ?? newKey();
    if (prior) {
      const status = await lookup(operation, key, actor);
      if (!status) return outcomeUnknown;
      if (status.saved) {
        settle(key);
        return { saved: true, result: status.result as Saves[O]["result"] };
      }
    } else {
      const replaced = record(operation, body);
      store([
        ...entries.filter((e) => replaced === null || record(e.operation, e.input) !== replaced),
        { operation, input: body, key, createdAt: now },
      ]);
    }

    const url = new URL(`${CLOUD_API_PREFIX}/${page}`, location.origin);
    const headers: Record<string, string> = { "X-Bokli-Actor-Id": actor, "Idempotency-Key": key };
    let init: RequestInit = { method, headers: { ...headers, "Content-Type": "application/json" }, body };
    if (operation === "sheet.delete") {
      for (const [name, value] of Object.entries(input as Record<string, unknown>)) url.searchParams.set(name, String(value));
      init = { method, headers };
    }
    const reply = await sendCloudWrite(new Request(url, init));
    const data = await reply.json().catch(() => ({}));
    settle(key); // stored or refused: either way the outcome is known
    return reply.ok ? { saved: true, result: data } : { saved: false, error: { error: data.error, code: data.code } };
  } catch (err) {
    if (err instanceof CloudOutcomeUnknownError) return outcomeUnknown;
    const { message, code } = err as { message?: string; code?: string };
    return { saved: false, error: { error: message, code } };
  }
}

/**
 * Saves of this kind left unconfirmed by an earlier page or another tab: asks the
 * server once about each. Once the screen has shown the answer it calls
 * `shown()`: saved ones are forgotten, and each not-saved one is listed only
 * once (its key stays stored, so saving the same input again can't count twice).
 */
export async function checkUnconfirmed<O extends CloudOperation>(
  operation: O,
): Promise<{ saved: SaveInput<O>[]; notSaved: SaveInput<O>[]; shown: () => void }> {
  const found = { saved: [] as SaveInput<O>[], notSaved: [] as SaveInput<O>[], shown: () => {} };
  const entries = load().filter((e) => e.operation === operation);
  if (!entries.length) return found;
  const actor = await cloudIdentity().then((i) => String(i.id), () => null);
  if (!actor) return found;
  const answers = await Promise.all(entries.map((e) => lookup(operation, e.key, actor)));
  const saved = entries.filter((_, i) => answers[i]?.saved === true);
  const notSaved = entries.filter((e, i) => answers[i]?.saved === false && !e.reported);
  return {
    saved: saved.map((e) => JSON.parse(e.input)),
    notSaved: notSaved.map((e) => JSON.parse(e.input)),
    shown: () => {
      for (const e of saved) settle(e.key);
      const reported = new Set(notSaved.map((e) => e.key));
      if (reported.size) store(load().map((e) => (reported.has(e.key) ? { ...e, reported: true } : e)));
    },
  };
}
