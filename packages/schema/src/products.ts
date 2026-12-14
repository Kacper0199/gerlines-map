/**
 * Product codes a route name may start with, the list of `products.py` of the static import (rule `delfi:name`),
 * which its test holds equal to this one. The train detail and journey legs read a product from a route name with it
 * when a trip has no `trip_product` row.
 */
export const PRODUCT_CODES: ReadonlySet<string> = new Set([
  "ICE",
  "TGV",
  "THA",
  "RJX",
  "ES",
  "EST",
  "FR",
  "IC",
  "EC",
  "ECE",
  "ECM",
  "FLX",
  "RJ",
  "D",
  "EN",
  "NJ",
  "RE",
  "IRE",
  "MEX",
  "FEX",
  "RX",
  "REX",
  "HBX",
  "EX",
  "IR",
  "RR",
  "S",
  "RS",
  "RB",
  "R",
  "OS",
  "SP",
]);

/** Codes written in mixed case where they come from (Czech Osobní and Spěšný vlak). */
export const CANONICAL_PRODUCTS: ReadonlyMap<string, string> = new Map([
  ["OS", "Os"],
  ["SP", "Sp"],
]);

const DB_FERNVERKEHR = "db-fernverkehr-ag";
/** The trains between Germany and France: some run as ICE, some as TGV, and the timetable files both under DB. */
const FRANCE_NUMBER = /^0*95\d{2}$/;

/**
 * ICE for a high-speed train of DB Fernverkehr whose product no source names (lines 3 and 4 of the timetable from
 * November 2026): it runs no other high-speed product, but for the services to France, which stay without one.
 */
export function ownHighSpeedProduct(train: {
  readonly operatorId: string | null;
  readonly category: string;
  readonly trainNumber: string | null;
}): string | null {
  const own = train.operatorId === DB_FERNVERKEHR && train.category === "hsr";
  return own && train.trainNumber !== null && !FRANCE_NUMBER.test(train.trainNumber) ? "ICE" : null;
}

const PREFIX = /^(\p{L}+)/u;
const NIGHT_LINE = /^\d+N$/u;

/** The product a route name starts with ("RE" of "RE10" or "Re 1", "ICE" of "ICE 42"), else null; never a night line's N. */
export function routeProduct(line: string | null): string | null {
  const text = line?.trim() ?? "";
  if (text === "" || NIGHT_LINE.test(text)) return null;
  const code = PREFIX.exec(text)?.[1]?.toUpperCase();
  if (!code || !PRODUCT_CODES.has(code)) return null;
  return CANONICAL_PRODUCTS.get(code) ?? code;
}
