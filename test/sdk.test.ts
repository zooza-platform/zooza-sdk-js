import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Core, type Operation } from "../src/core.js";
import { VERSION, Zooza, type ZoozaError, type ZoozaOptions } from "../src/index.js";

const options = { region: "eu", clientId: "id", clientSecret: "s3cret", ownerEmail: "o@example.com" } as const;
const token = () => Response.json({ access_token: "t", token_type: "Bearer", expires_in: 3600 });

/** An SDK whose API calls are answered by `answer`; token requests are answered here. */
function setup(answer: (url: string, init: RequestInit) => Response | Promise<Response>, extra: Partial<ZoozaOptions> = {}) {
  const sent: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    if (url.endsWith("/token")) return token();
    sent.push({ url, init });
    return answer(url, init);
  }) as unknown as typeof fetch;
  return { zooza: new Zooza({ ...options, fetch: fetcher, ...extra }), core: new Core({ ...options, fetch: fetcher, ...extra }), sent };
}
/** Never answers, but stops when the request is aborted, as fetch does. */
const hang = (_: string, init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));

afterEach(() => vi.unstubAllGlobals());

describe("creating a client", () => {
  it("refuses to start in a browser, and says why", () => {
    vi.stubGlobal("window", { document: {} });
    expect(() => new Zooza(options)).toThrow(/only on a server.*every visitor could take it/);
  });

  it("names a missing option and an unknown region", () => {
    expect(() => new Zooza({ ...options, clientSecret: "" })).toThrow("clientSecret is missing");
    expect(() => new Zooza({ ...options, region: "us" as "eu" })).toThrow("eu, uk, asia");
  });

  it("refuses to send a token over http, except to localhost", () => {
    expect(() => new Zooza({ ...options, baseUrl: "http://example.com/v3" })).toThrow("https");
    expect(() => new Zooza({ ...options, baseUrl: "http://localhost:3000/v3" })).not.toThrow();
  });

  it("uses the region's address", async () => {
    const { zooza, sent } = setup(() => Response.json([]), { region: "uk" });
    await zooza.programmes.list();
    expect(sent[0]!.url).toBe("https://uk.api.zooza.app/v3/courses");
  });
});

describe("calls", () => {
  it("leaves out undefined parameters and sends a JSON body", async () => {
    const { zooza, sent } = setup(() => Response.json({ total: 0, data: [] }));
    await zooza.classes.list({ page_size: 5, course_id: undefined } as object);
    expect(sent[0]!.url).toBe("https://api.zooza.app/v3/schedules?page_size=5");
    await zooza.registrations.update(5, { slots: 2 } as never, { query: { confirm_registration: 1 } as never });
    expect(sent[1]!.url).toBe("https://api.zooza.app/v3/registrations/5?confirm_registration=1");
    expect(sent[1]!.init.body).toBe('{"slots":2}');
  });

  it("reports the point budget", async () => {
    const headers = {
      "X-RateLimit-Limit": "60", "X-RateLimit-Remaining": "58", "X-RateLimit-Reset": "30",
      "X-RateLimit-Limit-Day": "1000", "X-RateLimit-Remaining-Day": "900", "X-RateLimit-Reset-Day": "3600",
    };
    const { zooza } = setup(() => Response.json([], { headers }));
    expect(zooza.points).toBeUndefined();
    await zooza.programmes.list();
    expect(zooza.points).toMatchObject({ minute: { limit: 60, remaining: 58 }, day: { limit: 1000, remaining: 900 } });
  });

  it("never follows a redirect, which could take the token elsewhere", async () => {
    const { zooza, sent } = setup(() => new Response(null, { status: 302, headers: { Location: "https://example.com" } }));
    await expect(zooza.programmes.list()).rejects.toMatchObject({ status: 302 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.init.redirect).toBe("manual");
  });

  it("refuses an answer that isn't the list it asked for", async () => {
    const { zooza } = setup(() => Response.json({ data: [] }));
    await expect(zooza.classes.listAll()).rejects.toThrow("instead of a list");
  });

  it("says what sending a write again would do, when the API documents it", async () => {
    const { core } = setup(() => Response.json({}, { status: 504 }));
    const op: Operation = { method: "POST", path: "/payments", repeat: "duplicate" };
    await expect(core.call(op, { body: [] })).rejects.toMatchObject({ mayHaveBeenApplied: true, repeat: "duplicate" });
  });
});

describe("time limits and cancelling", () => {
  it("gives up on a write that takes too long, and says it may have been applied", async () => {
    const { zooza, sent } = setup(hang, { timeout: 0.02 });
    const error: ZoozaError = await zooza.payments.recordMany([]).catch((e) => e);
    expect(error).toMatchObject({ status: undefined, mayHaveBeenApplied: true });
    expect(error.cause).toMatchObject({ message: "No answer in 0.02 seconds." });
    expect(sent).toHaveLength(1);
  });

  it("stops at once when the caller cancels, also while waiting to repeat", async () => {
    const reason = new Error("stop");
    const during = setup(hang);
    const waiting = setup(() => Response.json({}, { status: 429, headers: { "Retry-After": "30" } }));
    for (const { zooza, sent } of [during, waiting]) {
      const abort = new AbortController();
      const call = zooza.programmes.list({ signal: abort.signal });
      setTimeout(() => abort.abort(reason), 20);
      await expect(call).rejects.toBe(reason);
      expect(sent).toHaveLength(1);
    }
  });
});

it("reports the version that is published", () => {
  expect(VERSION).toBe(JSON.parse(readFileSync("package.json", "utf8")).version);
});
