#!/usr/bin/env node
// Is the contract this SDK is generated from still the published one?
//
//   node scripts/check-contract-drift.mjs              compare with the live documents
//   node scripts/check-contract-drift.mjs --update     vendor the live documents, then `npm run generate`
//   node scripts/check-contract-drift.mjs --against <file> [--api finance]
//                                                      compare with a local export; prints counts only
//
// Exit codes: 0 same contract, 1 it changed in a way that can break callers,
// 3 it only grew. Wording changes are not drift.
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";
import { resolver } from "./build-contract.mjs";

const SOURCES = {
  finance: "https://docs.venlyfinance.com/api-reference/Finance-API-Specs.yaml",
  fundflow: "https://docs.venlyfinance.com/api-reference/Fundflow-API.yaml",
};
const VERBS = ["get", "post", "put", "patch", "delete"];
const load = (text) => parse(text, { maxAliasCount: -1 });
const json = (content) => content?.["application/json"]?.schema ?? content?.["*/*"]?.schema;
const normal = (path) => path.replace(/^\/v1(?=\/)/, "").replace(/\{[^}]+\}/g, "{}");

/** Everything a caller can depend on, flattened to `place -> facts`. */
function surface(spec) {
  const { deref, shape } = resolver(spec);
  const out = new Map();
  // `variant`: inside a oneOf, where a required field only binds callers that pick that variant.
  const walk = (node, at, required, seen, variant = false) => {
    const raw = deref(node);
    if (!raw || seen.includes(raw) || seen.length > 8) return;
    const next = [...seen, raw];
    const merged = shape(raw);
    const entry = out.get(at) ?? { types: new Set(), values: new Set(), required };
    entry.nullable ||= raw.nullable === true || [raw.type].flat().includes("null");
    for (const type of [merged.type].flat()) if (type && type !== "null") entry.types.add(type);
    for (const value of raw.enum ?? []) if (value !== null) entry.values.add(String(value));
    out.set(at, entry);
    for (const alt of raw.oneOf ?? raw.anyOf ?? []) walk(alt, at, required, next, true);
    if (merged.items) walk(merged.items, `${at}[]`, false, next, variant);
    for (const [name, prop] of Object.entries(merged.properties)) {
      walk(prop, `${at}.${name}`, !variant && merged.required.includes(name), next, variant);
    }
  };
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const verb of VERBS) {
      const op = item[verb];
      if (!op) continue;
      const at = `${verb.toUpperCase()} ${normal(path)}`;
      out.set(at, { types: new Set(), values: new Set() });
      // Names matter: scope and identity checks are derived from them.
      const names = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      if (names.length) out.set(`${at} path ${names}`, { types: new Set(), values: new Set() });
      for (const param of [...(item.parameters ?? []), ...(op.parameters ?? [])].map(deref)) {
        if (param.in !== "path") walk(param.schema ?? json(param.content) ?? {}, `${at} request ?${param.name}`, !!param.required, []);
      }
      const body = json(deref(op.requestBody)?.content);
      if (body) walk(body, `${at} request body`, true, []);
      const ok = Object.entries(op.responses).find(([code, r]) => /^2/.test(code) && json(deref(r).content));
      if (ok) walk(json(deref(ok[1]).content), `${at} response`, true, []);
    }
  }
  return out;
}

/** What changed between two documents, split by whether existing callers can notice. */
export function compare(before, after) {
  const [old, now] = [surface(before), surface(after)];
  const breaking = [];
  const additive = [];
  for (const [at, was] of old) {
    const is = now.get(at);
    const request = at.includes(" request ");
    if (!is) {
      breaking.push(`removed: ${at}`);
      continue;
    }
    if (was.types.size && is.types.size && [...was.types].some((t) => !is.types.has(t))) {
      breaking.push(`type changed: ${at} ${[...was.types]} -> ${[...is.types]}`);
    }
    const gone = [...was.values].filter((v) => is.values.size && !is.values.has(v));
    const added = [...is.values].filter((v) => was.values.size && !was.values.has(v));
    if (gone.length) (request ? breaking : additive).push(`no longer listed: ${at} ${gone}`);
    if (added.length) additive.push(`new value: ${at} ${added}`);
    if (request && is.required && !was.required) breaking.push(`now required: ${at}`);
    if (!request && was.required && !is.required) breaking.push(`may now be missing: ${at}`);
    if (request && was.nullable && !is.nullable) breaking.push(`null no longer accepted: ${at}`);
    // Callers already handle an optional field that is missing.
    if (!request && is.nullable && !was.nullable) (was.required ? breaking : additive).push(`null now possible: ${at}`);
  }
  for (const [at, is] of now) {
    if (old.has(at)) continue;
    // A required field inside something the caller already sends breaks them; one in a new object does not.
    const parameter = / request \?[^.[]+$/.test(at) && old.has(at.split(" request ")[0]);
    const parent = at.replace(/(\.[^.[\]\s]+|\[\])$/, "");
    if (at.includes(" request ") && is.required && (parameter || (old.has(parent) && parent !== at))) breaking.push(`new required field: ${at}`);
    else additive.push(`new: ${at}`);
  }
  return { breaking, additive };
}

async function main(args) {
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const vendored = (api) => new URL(`../specs/upstream/${api}.yaml`, import.meta.url);
  const against = option("--against");
  if (against) {
    const { breaking, additive } = compare(load(readFileSync(vendored(option("--api") ?? "finance"), "utf8")), load(readFileSync(against, "utf8")));
    // Counts only: the export may not be public, and this output lands in logs.
    console.log(`${breaking.length} breaking and ${additive.length} additive differences`);
    return breaking.length ? 1 : additive.length ? 3 : 0;
  }
  let code = 0;
  for (const [api, url] of Object.entries(SOURCES)) {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    if (!res.ok || !/^openapi:/m.test(text)) throw new Error(`${url} did not return an OpenAPI document (HTTP ${res.status})`);
    if (text === readFileSync(vendored(api), "utf8")) {
      console.log(`${api}: identical to the published document`);
      continue;
    }
    const { breaking, additive } = compare(load(readFileSync(vendored(api), "utf8")), load(text));
    console.log(`${api}: ${breaking.length} breaking, ${additive.length} additive`);
    for (const line of [...breaking, ...additive]) console.log(`  ${line}`);
    if (args.includes("--update")) writeFileSync(vendored(api), text);
    else if (breaking.length) code = 1;
    else if (additive.length && code === 0) code = 3;
  }
  return code;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main(process.argv.slice(2));
