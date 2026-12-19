import { CLOUD_API_PREFIX, cloudOperations, type CloudMutation, type CloudOperation, type CloudOperationStatus, type CloudReads } from "./cloud-contract";
import type { ApiErrorPayload } from "./i18n";
import { CloudOutcomeUnknownError, sendCloudWrite } from "./cloud-write";

async function getJson<T>(url: string, headers?: HeadersInit, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { headers, signal, cache: "no-store", credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { code: data.code });
  return data;
}

export const READ_DEADLINE_MS = 15_000;

let identity: Promise<CloudReads["identity"]> | null = null;
export function cloudIdentity(): Promise<CloudReads["identity"]> {
  identity ??= getJson<CloudReads["identity"]>(`${CLOUD_API_PREFIX}/identity`).catch((err) => {
    identity = null;
    throw err;
  });
  return identity;
}

export function cloudRead<K extends Exclude<keyof CloudReads, "identity">>(page: K, query = "", signal?: AbortSignal): Promise<CloudReads[K]> {
  return getJson(`${CLOUD_API_PREFIX}/${page}${query}`, undefined, signal);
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
  | { saved: false; error: ApiErrorPayload };

const routes = Object.fromEntries(
  Object.entries(cloudOperations).map(([route, operation]) => [operation, route.split(" ")]),
) as Record<CloudOperation, [string, string]>;

interface PendingSave { operation: CloudOperation; input: string; key: string; createdAt: number; reported?: boolean }
const PENDING_SAVES_KEY = "bokli.pendingSaves";
const LEGACY_EXPENSE_KEY = "bokli.pendingExpenseAdds";
const PENDING_SAVE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
let unstored: PendingSave[] = [];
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
    const legacy = parse(storage.getItem(LEGACY_EXPENSE_KEY)).map((e) => {
      const { key, body, createdAt, reported } = (e ?? {}) as { key?: string; body?: string; createdAt?: number; reported?: boolean };
      return { operation: "expense.add", input: body, key, createdAt, reported };
    });
    stored = [...parse(storage.getItem(PENDING_SAVES_KEY)), ...legacy];
  } catch {}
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
    const answer = await getJson<CloudOperationStatus>(url.href, { "X-Bokli-Actor-Id": actor }, AbortSignal.timeout(READ_DEADLINE_MS));
    const result = answer?.saved === true ? answer.result : null;
    const valid = answer?.saved === false || (typeof result === "object" && result !== null && !Array.isArray(result));
    return valid ? answer : null;
  } catch {
    return null;
  }
}

const outcomeUnknown = { saved: false, error: { code: "outcomeUnknown", error: "Save outcome unknown" } } as const;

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
        let dayChangedSinceThatSave = false;
        if (operation === "sheet.save") {
          const { date } = input as SaveInput<"sheet.save">;
          const day = await cloudRead("sheets", `?date=${date}`, AbortSignal.timeout(READ_DEADLINE_MS)).catch(() => null);
          if (day?.data === undefined) return outcomeUnknown;
          const savedSheet = (status.result as Saves["sheet.save"]["result"]).sheet;
          dayChangedSinceThatSave = day.data?.sheet.id !== savedSheet.id || day.data.sheet.updatedAt !== savedSheet.updatedAt;
        }
        settle(key);
        if (dayChangedSinceThatSave) return { saved: false, error: { code: "sheetChanged", error: "Daily Sheet changed since this save" } };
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
    settle(key);
    return reply.ok ? { saved: true, result: data } : { saved: false, error: { error: data.error, code: data.code } };
  } catch (err) {
    if (err instanceof CloudOutcomeUnknownError) return outcomeUnknown;
    const { message, code } = err as { message?: string; code?: string };
    return { saved: false, error: { error: message, code } };
  }
}

export type SheetSave = SaveInput<"sheet.save">;

async function versionAfter(unconfirmed: SheetSave): Promise<string | null | undefined> {
  const entry = load().find((e) => e.operation === "sheet.save" && e.input === JSON.stringify(unconfirmed));
  if (!entry) return unconfirmed.updatedAt;
  const actor = await cloudIdentity().then((i) => String(i.id), () => null);
  const status = actor && (await lookup("sheet.save", entry.key, actor));
  if (!status) return undefined;
  return status.saved ? (status.result as Saves["sheet.save"]["result"]).sheet.updatedAt : unconfirmed.updatedAt;
}

export async function saveSheet(
  input: SheetSave,
  unconfirmed: SheetSave | null,
): Promise<{ reply: SaveOutcome<"sheet.save">; updatedAt: string | null; unconfirmed: SheetSave | null }> {
  let { updatedAt } = input;
  if (unconfirmed && JSON.stringify(unconfirmed) !== JSON.stringify(input)) {
    const version = await versionAfter(unconfirmed);
    if (version === undefined) return { reply: outcomeUnknown, updatedAt, unconfirmed };
    updatedAt = version;
  }
  const sent = { ...input, updatedAt };
  const reply = await save("sheet.save", sent);
  return { reply, updatedAt, unconfirmed: !reply.saved && reply.error.code === "outcomeUnknown" ? sent : null };
}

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
