/**
 * What changed between two versions of the API document, as someone who uses the SDK would notice it.
 *
 * `breaking`: code that worked may stop working or compiling. `added`: anything else a user can notice.
 * Texts aren't compared, and neither is a parameter that changed its meaning: that needs a person.
 */
const METHODS = ["get", "post", "put", "delete"];
const REPEAT_RANK = { no_effect: 0, side_effect: 1, duplicate: 1 };

export function compare(before, after) {
  const breaking = new Set();
  const added = new Set();
  const a = operations(before);
  const b = operations(after);

  for (const [id, old] of a) {
    const now = b.get(id);
    if (!now) breaking.add(`\`${old.name}\` is gone (${id})`);
    else if (now.name !== old.name) breaking.add(`\`${old.name}\` is now called \`${now.name}\``);
  }
  for (const [id, now] of b) {
    const old = a.get(id);
    if (!old) {
      added.add(`New method \`${now.name}\` (${id})`);
      continue;
    }
    const { name } = now;
    if (old.list !== now.list) breaking.add(`\`${name}\` returns a different kind of list`);
    const from = old.op["x-zooza-repeat"];
    const to = now.op["x-zooza-repeat"];
    if (from !== to) {
      const worse = from !== undefined && (to === undefined || REPEAT_RANK[to] > REPEAT_RANK[from]);
      (worse ? breaking : added).add(`\`${name}\`: sending it twice is now \`${to ?? "unknown"}\`${from ? `, was \`${from}\`` : ""}`);
    }
    parameters(name, old, now);
    body(name, old, now);
    answer(name, old, now);
  }
  return { breaking: [...breaking], added: [...added] };

  function operations(doc) {
    const found = new Map();
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const method of METHODS) {
        const sdk = item[method]?.["x-zooza-sdk"];
        if (!sdk || sdk.resource === "auth") continue;
        found.set(`${method.toUpperCase()} ${path}`, { name: `${sdk.resource}.${sdk.method}`, list: sdk.list, op: item[method] });
      }
    }
    return found;
  }

  function parameters(name, old, now) {
    const index = (doc, op) => new Map((op.parameters ?? []).map((p) => resolve(doc, p)).filter((p) => p.in === "query").map((p) => [p.name, p]));
    const was = index(before, old.op);
    const is = index(after, now.op);
    for (const key of was.keys()) if (!is.has(key)) breaking.add(`\`${name}\`: parameter \`${key}\` is gone`);
    for (const [key, p] of is) {
      const q = was.get(key);
      const label = `\`${name}\`: parameter \`${key}\``;
      if (!q) (p.required ? breaking : added).add(`${label} is new${p.required ? " and required" : ""}`);
      else {
        if (p.required && !q.required) breaking.add(`${label} is now required`);
        if (p["x-zooza-switch"] && !q["x-zooza-switch"]) breaking.add(`${label} can only be \`true\` or left out`);
        else schema(q.schema, p.schema, label, "request", new Set());
      }
    }
  }

  function body(name, old, now) {
    const was = resolve(before, old.op.requestBody);
    const is = resolve(after, now.op.requestBody);
    if (!was && !is) return;
    if (!was || !is) return void breaking.add(`\`${name}\` ${is ? "now takes" : "no longer takes"} a body`);
    schema(json(was), json(is), `\`${name}\`: request`, "request", new Set());
  }

  function answer(name, old, now) {
    const success = (doc, op) => json(resolve(doc, Object.entries(op.responses ?? {}).find(([status]) => /^2/.test(status))?.[1]));
    schema(success(before, old.op), success(after, now.op), `\`${name}\`: answer`, "response", new Set());
  }

  /** `label` says where we are. It starts again at a named schema, so a change in a shared one is reported once. */
  function schema(old, now, label, side, seen) {
    if (old?.$ref && now?.$ref) {
      const pair = `${old.$ref} ${now.$ref}`;
      if (seen.has(pair)) return;
      seen.add(pair);
      label = `\`${now.$ref.split("/").pop()}\`${side === "request" ? " in a request" : ""}`;
    }
    const x = flat(before, old);
    const y = flat(after, now);
    if (!x && !y) return;
    if (!x || !y) return void (y ? added : breaking).add(`${label} is ${y ? "now" : "no longer"} described`);

    if (shape(x) !== shape(y)) return void breaking.add(`${label} is now ${shape(y)}, was ${shape(x)}`);
    if (Boolean(x.nullable) !== Boolean(y.nullable)) {
      // An answer that may be null, or a request that may no longer be, breaks code.
      ((side === "response") === Boolean(y.nullable) ? breaking : added).add(`${label} ${y.nullable ? "can now be" : "is no longer"} \`null\``);
    }
    const values = (s) => (s.enum ?? []).filter((v) => v !== null).map(String);
    if (x.enum || y.enum) {
      const gone = x.enum ? values(x).filter((v) => y.enum && !values(y).includes(v)) : [];
      const extra = y.enum ? values(y).filter((v) => x.enum && !values(x).includes(v)) : [];
      const list = (vs) => vs.map((v) => `\`${v}\``).join(", ");
      if (side === "request" && !x.enum) breaking.add(`${label} now takes only ${list(values(y))}`);
      if (gone.length) (side === "request" ? breaking : added).add(`${label} no longer has ${list(gone)}`);
      if (extra.length) added.add(`${label} can also be ${list(extra)}`);
    }

    const required = (s, key) => (s.required ?? []).includes(key);
    const always = [];
    for (const key of Object.keys(x.properties ?? {})) {
      if (y.properties?.[key] === undefined) breaking.add(`${label}: \`${key}\` is gone`);
    }
    for (const [key, child] of Object.entries(y.properties ?? {})) {
      const was = x.properties?.[key];
      if (was === undefined) {
        const must = side === "request" && required(y, key);
        (must ? breaking : added).add(`${label}: \`${key}\` is new${must ? " and required" : ""}`);
        continue;
      }
      if (required(x, key) !== required(y, key)) {
        if (side === "request") (required(y, key) ? breaking : added).add(`${label}: \`${key}\` is ${required(y, key) ? "now required" : "no longer required"}`);
        else if (required(y, key)) always.push(key);
        else breaking.add(`${label}: \`${key}\` may now be missing`);
      }
      schema(was, child, `${label}: \`${key}\``, side, seen);
    }
    if (always.length > 3) added.add(`${label}: ${always.length} fields are now always there`);
    else if (always.length) added.add(`${label}: ${always.map((k) => `\`${k}\``).join(", ")} ${always.length > 1 ? "are" : "is"} now always there`);
    if (x.items || y.items) schema(x.items, y.items, `${label}, each item`, side, seen);
  }
}

const json = (part) => part?.content?.["application/json"]?.schema;

function resolve(doc, node) {
  while (node?.$ref) node = node.$ref.slice(2).split("/").reduce((o, k) => o[k.replace(/~1/g, "/").replace(/~0/g, "~")], doc);
  return node;
}

/** The schema with its reference followed and its `allOf` parts put together. */
function flat(doc, node) {
  const s = resolve(doc, node);
  if (!s?.allOf) return s;
  return s.allOf.map((part) => flat(doc, part)).concat({ ...s, allOf: undefined }).reduce((all, part) => ({
    ...all,
    ...Object.fromEntries(Object.entries(part).filter(([, v]) => v !== undefined)),
    properties: { ...all.properties, ...part.properties },
    required: [...(all.required ?? []), ...(part.required ?? [])],
  }), {});
}

function shape(s) {
  const options = s.oneOf ?? s.anyOf;
  if (options) return `one of ${options.map((o) => o.$ref?.split("/").pop() ?? shape(o)).sort().join(", ")}`;
  const type = s.type ?? (s.properties ? "object" : "anything");
  return type === "integer" ? "number" : type;
}

/** Before 1.0.0 a breaking change raises the middle number; after it, the first. */
export function nextVersion(version, { breaking, added }) {
  const [major, minor, patch] = version.split(".").map(Number);
  if (major === 0) return breaking.length ? `0.${minor + 1}.0` : `0.${minor}.${patch + 1}`;
  if (breaking.length) return `${major + 1}.0.0`;
  return added.length ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}
