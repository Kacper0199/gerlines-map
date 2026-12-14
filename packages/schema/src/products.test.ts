import { describe, expect, it } from "vitest";
import { ownHighSpeedProduct, routeProduct } from "./products.ts";

describe("ownHighSpeedProduct", () => {
  const train = { operatorId: "db-fernverkehr-ag", category: "hsr", trainNumber: "1070" };
  it("names DB's own high-speed trains ICE and no other train", () => {
    expect(ownHighSpeedProduct(train)).toBe("ICE");
    expect(ownHighSpeedProduct({ ...train, trainNumber: "009580" })).toBeNull();
    expect(ownHighSpeedProduct({ ...train, trainNumber: null })).toBeNull();
    expect(ownHighSpeedProduct({ ...train, operatorId: "sncf" })).toBeNull();
    expect(ownHighSpeedProduct({ ...train, category: "ld" })).toBeNull();
  });
});

describe("routeProduct", () => {
  it.each([
    ["ICE", "ICE"],
    ["ICE 42", "ICE"],
    ["IC17", "IC"],
    ["EC", "EC"],
    ["RE10a", "RE"],
    ["RE10", "RE"],
    ["Re 1", "RE"],
    ["FEX", "FEX"],
    ["S1", "S"],
    ["FLX20", "FLX"],
    ["Os", "Os"],
    ["OS 5", "Os"],
    ["sp 1234", "Sp"],
  ])("reads the product of %j", (line, product) => {
    expect(routeProduct(line)).toBe(product);
  });

  it.each(["29", "43N", "U5", "Chiemseebahn", "Linie A", " ", "", null])(
    "finds no product in %j",
    (line) => {
      expect(routeProduct(line)).toBeNull();
    },
  );
});
