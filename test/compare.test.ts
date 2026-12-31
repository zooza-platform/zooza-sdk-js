import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script without types
import { compare, nextVersion } from "../scripts/lib/compare.mjs";

/** A small document with one read and one write. `edit` changes a copy of it. */
function change(edit: (doc: any) => void) {
  const doc = {
    paths: {
      "/things": {
        get: {
          "x-zooza-sdk": { resource: "things", method: "list", list: "paged" },
          parameters: [{ name: "ended", in: "query", schema: { type: "boolean" } }, { name: "sort", in: "query", schema: { type: "string", enum: ["a", "b"] } }],
          responses: { 200: { content: { "application/json": { schema: { type: "object", properties: { data: { type: "array", items: { $ref: "#/components/schemas/Thing" } } } } } } } },
        },
        post: {
          "x-zooza-sdk": { resource: "things", method: "create" },
          "x-zooza-repeat": "no_effect",
          requestBody: { content: { "application/json": { schema: { type: "object", required: ["name"], properties: { name: { type: "string" }, size: { type: "integer" } } } } } },
          responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Thing" } } } } },
        },
      },
    },
    components: { schemas: { Thing: { type: "object", required: ["id"], properties: { id: { type: "integer" }, state: { type: "string", enum: ["on"] }, parent: { $ref: "#/components/schemas/Thing" } } } } },
  };
  const after: any = structuredClone(doc);
  edit(after);
  return compare(doc, after) as { breaking: string[]; added: string[] };
}
const list = (d: any) => d.paths["/things"].get;
const create = (d: any) => d.paths["/things"].post;
const input = (d: any) => create(d).requestBody.content["application/json"].schema;
const thing = (d: any) => d.components.schemas.Thing;

describe("changes that can break code", () => {
  it.each<[string, (d: any) => void, string]>([
    ["a method that is gone", (d) => delete d.paths["/things"].post, "`things.create` is gone (POST /things)"],
    ["a renamed method", (d) => (create(d)["x-zooza-sdk"].method = "add"), "`things.create` is now called `things.add`"],
    ["another kind of list", (d) => (list(d)["x-zooza-sdk"].list = "plain"), "`things.list` returns a different kind of list"],
    ["a parameter that is gone", (d) => list(d).parameters.pop(), "`things.list`: parameter `sort` is gone"],
    ["a parameter that became required", (d) => (list(d).parameters[1].required = true), "`things.list`: parameter `sort` is now required"],
    ["a filter that is only ever on", (d) => (list(d).parameters[0]["x-zooza-switch"] = true), "`things.list`: parameter `ended` can only be `true` or left out"],
    ["a value no longer accepted", (d) => list(d).parameters[1].schema.enum.pop(), "`things.list`: parameter `sort` no longer has `b`"],
    ["a request field that became required", (d) => input(d).required.push("size"), "`things.create`: request: `size` is now required"],
    ["a request field that changed type", (d) => (input(d).properties.size.type = "string"), "`things.create`: request: `size` is now string, was number"],
    ["an answer field that is gone", (d) => delete thing(d).properties.state, "`Thing`: `state` is gone"],
    ["an answer field that may be missing", (d) => (thing(d).required = []), "`Thing`: `id` may now be missing"],
    ["an answer field that may be null", (d) => (thing(d).properties.id.nullable = true), "`Thing`: `id` can now be `null`"],
    ["a write that became less safe to repeat", (d) => (create(d)["x-zooza-repeat"] = "duplicate"), "`things.create`: sending it twice is now `duplicate`, was `no_effect`"],
  ])("%s", (_, edit, expected) => {
    expect(change(edit)).toEqual({ breaking: [expected], added: [] });
  });
});

describe("additions", () => {
  it.each<[string, (d: any) => void, string]>([
    ["a new method", (d) => (d.paths["/more"] = { get: { "x-zooza-sdk": { resource: "more", method: "get" } } }), "New method `more.get` (GET /more)"],
    ["a new parameter", (d) => list(d).parameters.push({ name: "q", in: "query", schema: { type: "string" } }), "`things.list`: parameter `q` is new"],
    ["a new answer field", (d) => (thing(d).properties.note = { type: "string" }), "`Thing`: `note` is new"],
    ["a field that is now always there", (d) => thing(d).required.push("state"), "`Thing`: `state` is now always there"],
    ["a new value in an answer", (d) => thing(d).properties.state.enum.push("off"), "`Thing`: `state` can also be `off`"],
  ])("%s", (_, edit, expected) => {
    expect(change(edit)).toEqual({ breaking: [], added: [expected] });
  });

  it("ignores changed texts", () => {
    expect(change((d) => (thing(d).description = list(d).summary = "Other words"))).toEqual({ breaking: [], added: [] });
  });
});

it("suggests the next version", () => {
  const of = (breaking: number, added: number) => ({ breaking: Array(breaking).fill("x"), added: Array(added).fill("x") });
  expect([nextVersion("0.1.1", of(1, 1)), nextVersion("0.1.1", of(0, 1)), nextVersion("1.2.3", of(1, 0)), nextVersion("1.2.3", of(0, 1)), nextVersion("1.2.3", of(0, 0))]).toEqual(
    ["0.2.0", "0.1.2", "2.0.0", "1.3.0", "1.2.4"],
  );
});
