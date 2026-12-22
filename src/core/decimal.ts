import { VenlyRequestError } from "./errors.js";

/**
 * An amount: a decimal string, or a number. Prefer strings. A JavaScript number
 * holds about 15 significant digits, and some supported assets use 18 decimals.
 */
export type DecimalInput = string | number;

/** An exact decimal on its way to the wire, written as a bare JSON number. */
export class DecimalLiteral {
  constructor(readonly text: string) {}
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,3}))?$/;

/** `"1E-18"` and `1e21` in plain notation without padding zeros; undefined when not a decimal. */
export function plainDecimal(value: string | number): string | undefined {
  const match = DECIMAL.exec(String(value));
  if (!match) return undefined;
  const [, sign, whole, fraction = "", exponent = "0"] = match;
  const point = whole.length + Number(exponent);
  const digits = whole + fraction;
  const padded = point < 0 ? "0".repeat(-point) + digits : digits.padEnd(point, "0");
  const at = Math.max(point, 0);
  const integer = padded.slice(0, at).replace(/^0+(?=\d)/, "") || "0";
  const rest = padded.slice(at).replace(/0+$/, "");
  const text = rest ? `${integer}.${rest}` : integer;
  return sign && text !== "0" ? `-${text}` : text;
}

/**
 * Turns an amount into what is sent. Strings go out digit for digit. A number is
 * refused when it is not finite (`JSON.stringify` would send `null`) or carries
 * more than 15 significant digits, because then its value is already a rounding
 * artefact such as `0.1 + 0.2`.
 */
export function wireAmount(field: string, value: unknown): DecimalLiteral {
  const plain =
    typeof value === "string" || (typeof value === "number" && Number.isFinite(value))
      ? plainDecimal(value)
      : undefined;
  if (plain === undefined) {
    throw new VenlyRequestError("invalid-amount", `${field} must be a decimal string or a finite number.`);
  }
  if (typeof value === "number" && plain.replace(/^-|\./g, "").replace(/^0+/, "").replace(/0+$/, "").length > 15) {
    throw new VenlyRequestError(
      "invalid-amount",
      `${field} ${value} has more digits than a JavaScript number holds exactly. Pass the amount as a string.`,
    );
  }
  // Leading zeros are not JSON. Trailing ones are kept: they are the caller's precision.
  const asTyped = typeof value === "string" && !/[eE]/.test(value);
  return new DecimalLiteral(asTyped ? value.replace(/^(-?)0+(?=\d)/, "$1") : plain);
}

/** `JSON.stringify` that writes `DecimalLiteral`s as numbers with every digit kept. */
export function stringifyJson(value: unknown): string {
  const mark = `${crypto.randomUUID()}:`;
  const text = JSON.stringify(value, (_key, v) => (v instanceof DecimalLiteral ? mark + v.text : v));
  return text.replace(new RegExp(`"${mark}(-?[0-9.]+)"`, "g"), "$1");
}

/** Digits that parsing dropped, per object and key. */
const dropped = new WeakMap<object, Record<string, string>>();

/** `JSON.parse` that remembers any number too long for a JavaScript number. */
export function parseJson(text: string): unknown {
  // Sixteen digits in a row (a decimal point aside) is the shortest a lossy number gets.
  if (!/\d(?:\.?\d){15}/.test(text)) return JSON.parse(text);
  const mark = `${crypto.randomUUID()}:`;
  const marked = text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (token) =>
    token[0] === '"' || plainDecimal(token) === plainDecimal(Number(token)) ? token : `"${mark}${token}"`,
  );
  return JSON.parse(marked, function (this: Record<string, unknown>, key, value) {
    if (typeof value !== "string" || !value.startsWith(mark)) return value;
    const literal = value.slice(mark.length);
    dropped.set(this, { ...dropped.get(this), [key]: literal });
    return Number(literal);
  });
}

/**
 * The exact decimal string of an amount the API returned.
 *
 * ```ts
 * exactDecimal(payout, "cryptoAmount"); // "1.000000000000000001"
 * payout.cryptoAmount;                  // 1
 * ```
 *
 * Read it from the object the SDK returned: a copy (`{ ...payout }`, a JSON
 * round trip, a cache) only has the rounded number.
 */
export function exactDecimal<T extends object>(resource: T, field: keyof T & string): string | undefined {
  const value = dropped.get(resource)?.[field] ?? resource[field];
  return typeof value === "string" || typeof value === "number" ? plainDecimal(value) : undefined;
}
