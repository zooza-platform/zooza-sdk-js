import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clock } from "../src/clock.js";
import { Zooza, ZoozaError } from "../src/index.js";
import behaviour from "./behaviour.json" with { type: "json" };

/** Runs the cases that every Zooza SDK must pass. test/behaviour.json is a copy: don't change it here. */

interface Reply { status?: number; headers?: Record<string, string>; body?: unknown; text?: string; drop?: boolean }
interface Expected {
  result?: unknown;
  refused?: boolean;
  error?: { status: number | null; code?: string; request_id?: string; may_have_been_applied: boolean; problems?: number };
}
interface Call { operation: string; ids?: string[]; query?: object; body?: unknown; after_seconds?: number; expect: Expected }
interface Case { name: string; parallel?: boolean; waits?: number[]; exchanges: { request: string; token?: string; reply: Reply }[]; calls: Call[] }

let now = 0;
let waits: number[] = [];
beforeEach(() => {
  now = Date.parse("2027-01-01T00:00:00Z");
  waits = [];
  vi.spyOn(clock, "now").mockImplementation(() => now);
  vi.spyOn(clock, "sleep").mockImplementation(async (seconds) => {
    waits.push(seconds);
    now += seconds * 1000;
  });
});
afterEach(() => vi.restoreAllMocks());

describe("behaviour shared by every Zooza SDK", () => {
  it.each(behaviour.cases as Case[])("$name", async (c) => {
    const expected = [...c.exchanges];
    const problems: string[] = [];
    const fetcher = (async (input: string, init: RequestInit) => {
      const url = new URL(input);
      url.searchParams.sort();
      const request = `${init.method} ${url.href.replace("https://api.zooza.app/v3", "")}`;
      const next = expected.shift();
      if (request !== next?.request) problems.push(`sent ${request}, expected ${next?.request ?? "nothing"}`);
      const auth = new Headers(init.headers).get("Authorization");
      if (auth !== (next?.token ? `Bearer ${next.token}` : null)) problems.push(`${request} carried ${auth}`);
      if (!next || next.reply.drop) throw new TypeError("fetch failed");
      const { status = 200, headers = {}, body, text } = next.reply;
      return new Response(text ?? JSON.stringify(body), { status, headers });
    }) as unknown as typeof fetch;
    const zooza = new Zooza({ region: "eu", clientId: "id", clientSecret: "s3cret", ownerEmail: "o@example.com", fetch: fetcher });

    const run = async (call: Call) => {
      now += (call.after_seconds ?? 0) * 1000;
      const [resource, method] = call.operation.split(".") as [keyof Zooza, string];
      const target = zooza[resource] as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      const args = [...(call.ids ?? []), ...(call.query ? [call.query] : []), ...(call.body !== undefined ? [call.body] : [])];
      const outcome = await target[method]!(...args).then((result) => ({ result }), (error: unknown) => ({ error }));

      const want = call.expect;
      if (want.refused) return expect(outcome).toHaveProperty("error", expect.any(TypeError));
      if (!want.error) return expect(outcome).toEqual({ result: want.result });
      const error = (outcome as { error?: ZoozaError }).error!;
      expect(error).toBeInstanceOf(ZoozaError);
      expect(error.status ?? null).toBe(want.error.status);
      expect(error.mayHaveBeenApplied).toBe(want.error.may_have_been_applied);
      if (want.error.code) expect(error.code).toBe(want.error.code);
      if (want.error.request_id) expect(error.requestId).toBe(want.error.request_id);
      if (want.error.problems) expect(error.problems).toHaveLength(want.error.problems);
      expect(`${error.message} ${JSON.stringify(error)}`).not.toContain("s3cret");
    };
    if (c.parallel) await Promise.all(c.calls.map(run));
    else for (const call of c.calls) await run(call);

    expect(problems).toEqual([]);
    expect(expected).toEqual([]);
    expect(waits).toEqual(c.waits ?? []);
  });
});
