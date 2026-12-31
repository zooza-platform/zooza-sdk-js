import { clock } from "./clock.js";
import { readErrorBody, ZoozaError, type RepeatEffect } from "./errors.js";
import { REVISION, SERVERS } from "./generated/meta.js";
import { VERSION } from "./version.js";

/** The region your company is in. A key works only there. */
export type Region = keyof typeof SERVERS;

export interface ZoozaOptions {
  /** The region of the company that created the key: `eu`, `uk` or `asia`. */
  region: Region;
  clientId: string;
  /** Read it from the environment or a secret store. Never put it in code. */
  clientSecret: string;
  /** The email of an owner of the company. Calls act as this owner. */
  ownerEmail: string;
  /** How often a call may be repeated after a `429`, or a read after an outage. Default 3. */
  maxRetries?: number;
  /** The longest wait before a repeat, in seconds. A longer `Retry-After` fails at once. Default 60. */
  maxRetryWait?: number;
  /** How long one try may take, in seconds. Default 60. */
  timeout?: number;
  /** Replaces the region's address, for example for a test server. Must be `https`, except on localhost. */
  baseUrl?: string;
  /** Replaces the global `fetch`. */
  fetch?: typeof globalThis.fetch;
}

export interface CallOptions {
  /** Cancels the call. A write that was already sent may still be made. */
  signal?: AbortSignal;
}

export interface Budget {
  limit: number;
  remaining: number;
  resetsAt: Date;
}

/** The company's point budget, as of the last answer. Every key of the company shares it. */
export interface Points {
  minute: Budget;
  day: Budget;
}

/** One API operation, as the generated code describes it. */
export interface Operation {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  /** Parameters with only one allowed value. */
  fixed?: Readonly<Record<string, string | number | boolean>>;
  list?: "paged" | "registrations" | "plain";
  repeat?: RepeatEffect;
}

type Query = Readonly<Record<string, unknown>>;
interface Input {
  ids?: readonly (string | number)[];
  query?: Query | undefined;
  body?: unknown;
  signal?: AbortSignal | undefined;
}

/** Renew a token this long before it expires. */
const RENEW_BEFORE_MS = 60_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** An answer that isn't ok, or no answer. `safe` says that repeating it can't make a change twice. */
interface Failure {
  status?: number;
  headers?: Headers;
  body?: unknown;
  cause?: unknown;
}

export class Core {
  /** The point budget reported by the last answer, or undefined before the first one. */
  points: Points | undefined;

  readonly #options: ZoozaOptions;
  readonly #base: string;
  readonly #maxRetries: number;
  readonly #maxWait: number;
  readonly #timeoutMs: number;
  #token: { value: string; expiresAt: number } | undefined;
  #tokenRequest: Promise<string> | undefined;

  constructor(options: ZoozaOptions) {
    const g = globalThis as { window?: { document?: unknown } };
    if (g.window?.document !== undefined) {
      throw new Error(
        "@zooza/api runs only on a server. A Zooza key acts as the company's owner, so in a browser every visitor could take it. " +
          "Call the API from your server and send the browser only what it needs.",
      );
    }
    for (const name of ["clientId", "clientSecret", "ownerEmail"] as const) {
      if (!options?.[name]) throw new Error(`Zooza: ${name} is missing.`);
    }
    if (options.baseUrl === undefined && !Object.hasOwn(SERVERS, options.region)) {
      throw new Error(`Zooza: region must be one of ${Object.keys(SERVERS).join(", ")}.`);
    }
    const url = new URL(options.baseUrl ?? SERVERS[options.region]);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw new Error("Zooza: baseUrl must use https, because every call carries your key's token.");
    }
    this.#base = url.href.replace(/\/+$/, "");
    this.#options = options;
    this.#maxRetries = options.maxRetries ?? 3;
    this.#maxWait = options.maxRetryWait ?? 60;
    this.#timeoutMs = (options.timeout ?? 60) * 1000;
  }

  async call(op: Operation, input: Input = {}): Promise<unknown> {
    const url = this.#url(op, input);
    const label = `${op.method} ${op.path}`;
    const write = op.method !== "GET";
    const body = input.body === undefined ? undefined : JSON.stringify(input.body);
    let renewed = false;

    for (let repeats = 0; ; ) {
      const token = await abortable(this.#accessToken(), input.signal);
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const answer = await this.#send(url, op.method, headers, body, input.signal);
      if ("ok" in answer) {
        if (op.list !== undefined) checkList(op, label, answer.ok);
        return answer.ok;
      }

      // Refused before it ran, so repeating is safe for a write too.
      if (answer.status === 401 && !renewed) {
        renewed = true;
        if (this.#token?.value === token) this.#token = undefined;
        continue;
      }
      const wait = this.#retryWait(answer, repeats, write);
      if (wait === undefined) throw toError(label, answer, write, op.repeat);
      repeats++;
      await clock.sleep(wait, input.signal);
    }
  }

  /** Reads every page of a list, and fails rather than return a part of it. */
  async all(op: Operation, input: Input = {}): Promise<unknown[]> {
    const label = `${op.method} ${op.path}`;
    const records: unknown[] = [];
    let longest = 0;
    for (let page = 0; ; page++) {
      const body = (await this.call(op, { ...input, query: { ...input.query, page } })) as Record<string, unknown>;
      const items = body[op.list === "registrations" ? "results" : "data"] as unknown[];
      const total = body.total as number;
      const capped = body.total_capped === true;
      records.push(...items);

      if (!capped && records.length >= total) return records;
      // A capped total is only a minimum: the list ends with a page shorter than the ones before it.
      const ended = items.length === 0 || (capped && page > 0 && items.length < longest);
      longest = Math.max(longest, items.length);
      if (!ended) continue;
      if (records.length >= total) return records;
      throw new ZoozaError(`${label} returned ${records.length} of ${total} records. The list may have changed while it was read.`, {
        status: 200,
        code: "incomplete_list",
      });
    }
  }

  #url(op: Operation, input: Input): string {
    const ids = [...(input.ids ?? [])];
    const path = op.path.replace(/\{([^}]+)\}/g, (_, name: string) => {
      const id = ids.shift();
      const value = typeof id === "number" && !Number.isFinite(id) ? "" : String(id ?? "");
      // A missing or crafted id would reach a different operation, such as the one that changes many records.
      if (!/^[\w-]+$/.test(value)) throw new TypeError(`${op.method} ${op.path}: ${name} isn't a valid id.`);
      return value;
    });
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...op.fixed, ...input.query })) {
      if (value !== undefined && value !== null) search.append(key, String(value));
    }
    return `${this.#base}${path}${search.size > 0 ? `?${search}` : ""}`;
  }

  /** One token for all calls. Calls that need a new one at the same time share one request. */
  #accessToken(): Promise<string> {
    if (this.#token && clock.now() < this.#token.expiresAt - RENEW_BEFORE_MS) return Promise.resolve(this.#token.value);
    this.#tokenRequest ??= this.#requestToken().finally(() => {
      this.#tokenRequest = undefined;
    });
    return this.#tokenRequest;
  }

  async #requestToken(): Promise<string> {
    const { clientId, clientSecret, ownerEmail } = this.#options;
    const body = JSON.stringify({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret, email: ownerEmail });
    for (let repeats = 0; ; repeats++) {
      const asked = clock.now();
      const answer = await this.#send(`${this.#base}/token`, "POST", { "Content-Type": "application/json" }, body);
      if ("ok" in answer) {
        const { access_token: value, expires_in: seconds } = isObject(answer.ok) ? answer.ok : {};
        if (typeof value !== "string" || typeof seconds !== "number") {
          throw new ZoozaError("Zooza: the token request returned an unexpected answer.", { status: 200 });
        }
        this.#token = { value, expiresAt: asked + seconds * 1000 };
        return value;
      }
      // Asking for a token changes nothing, so it may be repeated like a read. A refused login never is.
      const wait = this.#retryWait(answer, repeats, false);
      if (wait === undefined) {
        const hint =
          answer.status === 401
            ? " Check the client id and secret, that the key isn't revoked, that ownerEmail is an owner of the company, and the region."
            : "";
        throw toError("The token request", answer, false, undefined, hint);
      }
      await clock.sleep(wait);
    }
  }

  /** Seconds to wait before a repeat, or undefined when the call must not be repeated. */
  #retryWait(failure: Failure, repeats: number, write: boolean): number | undefined {
    if (repeats >= this.#maxRetries) return undefined;
    const limited = failure.status === 429;
    const outage = failure.status === undefined || failure.status >= 500;
    if (!limited && (write || !outage)) return undefined;
    const wait = retryAfter(failure.headers) ?? 2 ** repeats;
    return wait > this.#maxWait ? undefined : wait;
  }

  async #send(
    url: string,
    method: string,
    headers: Record<string, string>,
    body: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ ok: unknown } | Failure> {
    signal?.throwIfAborted();
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error(`No answer in ${this.#timeoutMs / 1000} seconds.`)), this.#timeoutMs);
    const send = this.#options.fetch ?? globalThis.fetch;
    let response: Response | undefined;
    let text: string;
    try {
      response = await send(url, {
        method,
        headers: { Accept: "application/json", "User-Agent": `zooza-sdk-js/${VERSION} (${REVISION})`, ...headers },
        ...(body === undefined ? {} : { body }),
        // A redirect would send the token or the key's secret somewhere else.
        redirect: "manual",
        signal: signal ? AbortSignal.any([signal, abort.signal]) : abort.signal,
      });
      text = await response.text();
    } catch (cause) {
      signal?.throwIfAborted();
      return { cause };
    } finally {
      clearTimeout(timer);
    }

    this.#readPoints(response.headers);
    let parsed: unknown = null;
    let readable = true;
    if (text !== "") {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
        readable = false;
      }
    }
    if (response.ok && readable) return { ok: parsed };
    return { status: response.status, headers: response.headers, body: parsed };
  }

  #readPoints(headers: Headers): void {
    const budget = (suffix: string): Budget | undefined => {
      const [limit, remaining, reset] = ["Limit", "Remaining", "Reset"].map((n) => headers.get(`X-RateLimit-${n}${suffix}`));
      if (!limit || !remaining || !reset) return undefined;
      return { limit: Number(limit), remaining: Number(remaining), resetsAt: new Date(clock.now() + Number(reset) * 1000) };
    };
    const minute = budget("");
    const day = budget("-Day");
    if (minute && day) this.points = { minute, day };
  }
}

function retryAfter(headers?: Headers): number | undefined {
  const value = Number(headers?.get("Retry-After") || Number.NaN);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function checkList(op: Operation, label: string, body: unknown): void {
  const good =
    op.list === "plain"
      ? Array.isArray(body)
      : isObject(body) && typeof body.total === "number" && Array.isArray(body[op.list === "registrations" ? "results" : "data"]);
  if (!good) throw new ZoozaError(`${label} returned an unexpected answer instead of a list.`, { status: 200, body });
}

function toError(label: string, failure: Failure, write: boolean, repeat?: RepeatEffect, hint = ""): ZoozaError {
  const { status } = failure;
  const read = readErrorBody(failure.body);
  const refused = status !== undefined && status >= 300 && status < 500;
  const mayHaveBeenApplied = write && !refused;
  let message =
    status === undefined
      ? `${label} got no answer`
      : status < 300
        ? `${label} returned an answer that can't be read`
        : `${label} answered ${status}${read.code ? ` ${read.code}` : ""}`;
  message += read.message ? `: ${read.message}` : ".";
  message += hint;
  if (mayHaveBeenApplied) message += " The change may have been made. Check before you send it again.";
  return new ZoozaError(message, {
    status,
    code: read.code,
    requestId: read.requestId ?? failure.headers?.get("X-Request-Id") ?? undefined,
    problems: status === 422 ? read.problems : undefined,
    body: failure.body,
    mayHaveBeenApplied,
    repeat: write ? repeat : undefined,
    retryAfter: status === 429 ? retryAfter(failure.headers) : undefined,
    cause: failure.cause,
  });
}
