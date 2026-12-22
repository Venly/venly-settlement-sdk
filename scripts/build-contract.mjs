#!/usr/bin/env node
// Builds everything the SDK knows about the API from two inputs per API:
//
//   specs/upstream/<api>.yaml   the published customer document, byte for byte
//   specs/overlay/<api>.yaml    reviewed additions (optional)
//
// and writes specs/<api>.yaml, the TypeScript types, and the operation table
// the runtime uses for paths, retries, response checks and exact amounts.
//
// The input is the PUBLISHED document on purpose. SDK 0.5 to 0.8 were generated
// from the service's introspected document, which describes handler return types
// rather than the JSON on the wire. That is how payout creation came to resolve
// to `undefined` and wallets came to be typed as balance rows.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { parse, stringify } from "yaml";
import openapiTS, { astToString } from "openapi-typescript";

const root = new URL("..", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const write = (p, s) => writeFileSync(new URL(p, root), s);
const VERBS = ["get", "post", "put", "patch", "delete"];

/** POSTs the published guides document as computations that store nothing. */
const SAFE_POSTS = new Set([
  "calculatedFee",
  "preparePayoutRouteOwnershipProof",
  "prepareVirtualBankAccountOwnershipProof",
]);

/** Sub-paths that act on the resource named just before them. */
const ACTION =
  /\{(\w+)\}\/(close|settlements|reversal|shortfall-resolution|ownership-proof\/complete|approve|reject|cancel|amount|initiate|tx-hash)$/;

export function compose(api) {
  const spec = parse(read(`specs/upstream/${api}.yaml`), { maxAliasCount: -1 });
  const overlayPath = `specs/overlay/${api}.yaml`;
  if (!existsSync(new URL(overlayPath, root))) return spec;
  const overlay = parse(read(overlayPath), { maxAliasCount: -1 });
  for (const [path, item] of Object.entries(overlay.paths ?? {})) {
    for (const verb of Object.keys(item)) {
      if (spec.paths[path]?.[verb]) {
        throw new Error(`${verb.toUpperCase()} ${path} is published now; remove it from ${overlayPath}`);
      }
    }
    spec.paths[path] = { ...spec.paths[path], ...item };
  }
  const schemas = spec.components.schemas;
  for (const [name, schema] of Object.entries(overlay.schemas ?? {})) {
    if (schemas[name]) throw new Error(`schema ${name} is published now; remove it from ${overlayPath}`);
    schemas[name] = schema;
  }
  for (const [alias, target] of Object.entries(overlay.aliases ?? {})) {
    if (schemas[alias]) throw new Error(`alias ${alias} collides with a published schema`);
    if (!schemas[target]) throw new Error(`alias ${alias} points at missing schema ${target}`);
    schemas[alias] = { $ref: `#/components/schemas/${target}`, deprecated: true };
  }
  return spec;
}

export function resolver(spec) {
  const deref = (node) => {
    while (node?.$ref) node = node.$ref.slice(2).split("/").reduce((at, key) => at?.[key], spec);
    return node;
  };
  /** Properties and required names with allOf merged. */
  const shape = (node) => {
    node = deref(node);
    if (!node) return { properties: {}, required: [] };
    const out = { type: node.type, items: node.items, properties: { ...node.properties }, required: [...(node.required ?? [])] };
    for (const part of node.allOf ?? []) {
      const s = shape(part);
      Object.assign(out.properties, s.properties);
      out.required.push(...s.required);
      out.type ??= s.type;
      out.items ??= s.items;
    }
    return out;
  };
  return { deref, shape };
}

const jsonSchema = (content) => content?.["application/json"]?.schema ?? content?.["*/*"]?.schema;

function describe(spec, path, item, verb) {
  const { deref, shape } = resolver(spec);
  const op = item[verb];
  const out = { method: verb.toUpperCase(), path };
  const pathParams = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

  // Request: where the idempotency key lives, and which fields are decimals.
  const body = jsonSchema(deref(op.requestBody)?.content);
  const decimals = [];
  let keyPath;
  const walk = (node, at, depth) => {
    const raw = deref(node);
    if (!raw || depth > 4) return;
    if (raw.type === "number") decimals.push(at);
    if (raw.type === "array") return walk(raw.items, `${at}[]`, depth + 1);
    for (const alt of raw.oneOf ?? raw.anyOf ?? []) walk(alt, at, depth + 1);
    for (const [name, prop] of Object.entries(shape(raw).properties)) {
      const next = at ? `${at}.${name}` : name;
      if (name === "idempotencyKey") keyPath ??= next;
      walk(prop, next, depth + 1);
    }
  };
  if (body) walk(body, "", 0);

  // A write guarded by a version runs at most once anyway, but repeating it
  // after it went through answers "stale version", which hides the success.
  const versioned = body !== undefined && "version" in shape(body).properties;
  if (verb === "get" || verb === "delete" || (verb === "put" && !versioned) || SAFE_POSTS.has(op.operationId)) out.retry = "safe";
  else out.retry = keyPath ? "keyed" : "once";
  if (keyPath && out.retry === "keyed") out.key = keyPath;
  if (decimals.length) out.decimals = [...new Set(decimals)];

  // Response: envelope kind, identity and parent linkage.
  const ok = Object.entries(op.responses).filter(([code]) => /^2/.test(code));
  if (!ok.length) throw new Error(`${op.operationId} documents no success response`);
  const contents = ok.map(([, r]) => deref(r).content ?? {});
  const json = contents.map(jsonSchema).find(Boolean);
  if (!json) {
    const types = contents.flatMap((c) => Object.keys(c));
    out.result = types.includes("application/pdf") ? "binary" : types.length ? "text" : "none";
    return [op.operationId, out];
  }
  const envelope = shape(json);
  const result = envelope.properties.result;
  if (!result) {
    out.result = "ack";
    return [op.operationId, out];
  }
  const target = shape(result);
  const isList = target.type === "array";
  out.result = isList ? (envelope.properties.pagination ? "page" : "array") : "object";
  const entity = isList ? shape(target.items) : target;
  if (entity.properties.id) {
    out.id = true;
    const self = path.match(/\{(\w+)\}$/)?.[1] ?? path.match(ACTION)?.[1];
    if (self && !isList) out.self = self;
  }
  const links = {};
  for (const param of pathParams) {
    if (param === out.self) continue;
    if (entity.properties[param]) links[param] = [param];
    else if (param === "accountId" && entity.properties.senderAccountId) links[param] = ["senderAccountId", "receiverAccountId"];
  }
  if (Object.keys(links).length) out.links = links;
  return [op.operationId, out];
}

export function operationTable(spec) {
  const table = {};
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const verb of VERBS) {
      if (!item[verb]) continue;
      if (!/^\/[\w/{}-]+$/.test(path)) throw new Error(`unexpected path ${path}`);
      const withParams = { ...item, [verb]: item[verb] };
      const [id, entry] = describe(spec, path, withParams, verb);
      if (!id || table[id]) throw new Error(`missing or duplicate operationId on ${verb} ${path}`);
      table[id] = entry;
    }
  }
  return table;
}

export async function render(api) {
  const spec = compose(api);
  const table = operationTable(spec);
  const sha = createHash("sha256").update(read(`specs/upstream/${api}.yaml`)).digest("hex");
  const banner = `// GENERATED by scripts/build-contract.mjs. Do not edit; run \`npm run generate\`.\n`;
  const Name = api === "finance" ? "finance" : "fundflow";
  return {
    [`specs/${api}.yaml`]:
      `# GENERATED by scripts/build-contract.mjs from specs/upstream/${api}.yaml` +
      `${existsSync(new URL(`specs/overlay/${api}.yaml`, root)) ? ` and specs/overlay/${api}.yaml` : ""}. Do not edit.\n` +
      `# upstream version ${spec.info.version}, sha256 ${sha}\n` +
      stringify(spec, { aliasDuplicateObjects: false }),
    [`src/generated/${api}.ts`]: banner + astToString(await openapiTS(spec)),
    [`src/generated/${api}-operations.ts`]:
      banner +
      `import type { OperationSpec } from "../core/operations.js";\n\n` +
      `export const ${Name}Operations = ${JSON.stringify(table, null, 2)} as const satisfies Record<string, OperationSpec>;\n\n` +
      `export type ${api === "finance" ? "Finance" : "Fundflow"}OperationId = keyof typeof ${Name}Operations;\n`,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const api of ["finance", "fundflow"]) {
    const files = await render(api);
    for (const [path, content] of Object.entries(files)) write(path, content);
    console.log(`${api}: ${Object.keys(operationTable(compose(api))).length} operations`);
  }
}
