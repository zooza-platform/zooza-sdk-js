/** One validation problem of a `422`, as the API reports it. */
export interface ZoozaProblem {
  /** `body`, `query` or `path`. */
  location: string;
  /** A JSON Pointer into the body, or the parameter's name. */
  path: string;
  code: string;
  message: string;
  expected?: Record<string, unknown>;
  received?: { type: string; value?: unknown };
}

/** What sending the same write again would do. */
export type RepeatEffect = "no_effect" | "duplicate" | "side_effect";

export interface ZoozaErrorDetails {
  status?: number | undefined;
  code?: string | undefined;
  requestId?: string | undefined;
  problems?: ZoozaProblem[] | undefined;
  body?: unknown;
  mayHaveBeenApplied?: boolean | undefined;
  repeat?: RepeatEffect | undefined;
  retryAfter?: number | undefined;
  cause?: unknown;
}

/** Every failed call throws this one class. */
export class ZoozaError extends Error {
  /** HTTP status. Undefined when no answer arrived. */
  readonly status: number | undefined;
  /** A stable code, such as `rate_limited`, or a four-digit one such as `0065`. Branch on this, not on the message. */
  readonly code: string | undefined;
  /** Quote it when you contact support. */
  readonly requestId: string | undefined;
  /** On a `422`: every validation problem. Otherwise empty. */
  readonly problems: ZoozaProblem[];
  /** The answer's body, as received. */
  readonly body: unknown;
  /** True when a write failed in a way that doesn't rule out that the change was made. Check before you send it again. */
  readonly mayHaveBeenApplied: boolean;
  /** What sending this write again would do, when the API documents it. */
  readonly repeat: RepeatEffect | undefined;
  /** On a `429`: seconds to wait. */
  readonly retryAfter: number | undefined;

  constructor(message: string, details: ZoozaErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = "ZoozaError";
    this.status = details.status;
    this.code = details.code;
    this.requestId = details.requestId;
    this.problems = details.problems ?? [];
    this.body = details.body;
    this.mayHaveBeenApplied = details.mayHaveBeenApplied ?? false;
    this.repeat = details.repeat;
    this.retryAfter = details.retryAfter;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** Reads the API's three error bodies: `Error`, `RequestError` and the token endpoint's OAuth error. */
export function readErrorBody(body: unknown): { code?: string; message?: string; requestId?: string; problems?: ZoozaProblem[] } {
  if (!isObject(body)) return {};
  const out: ReturnType<typeof readErrorBody> = {};
  const code = text(body.error);
  if (code !== undefined) {
    out.code = code;
    const message = text(body.message) ?? text(body.error_description);
    if (message !== undefined) out.message = message;
    const requestId = text(body.request_id);
    if (requestId !== undefined) out.requestId = requestId;
    if (Array.isArray(body.errors)) out.problems = body.errors.filter(isObject) as unknown as ZoozaProblem[];
    return out;
  }
  // RequestError: { errors: [{ "0065": "Resource not found" }] }. Key "0" only carries what was refused.
  const first: unknown = Array.isArray(body.errors) ? body.errors[0] : undefined;
  if (isObject(first)) {
    const key = Object.keys(first).find((k) => k !== "0");
    if (key !== undefined) {
      out.code = key;
      const message = [text(first[key]), text(first["0"])].filter(Boolean).join(" ");
      if (message) out.message = message;
    }
  }
  return out;
}
