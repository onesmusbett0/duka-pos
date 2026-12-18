import { describe, expect, it } from "vitest";
import { PRODUCT_IMAGE_OPTIONS, searchProductImages } from "../src/lib/productImages";

describe("product image picker search", () => {
  it("finds the preset soap image without case sensitivity", () => {
    expect(searchProductImages(" SOAP ")).toContainEqual(
      expect.objectContaining({
        name: "Geisha Soap 225g",
        imageSheet: "home",
        imageIndex: 0,
      }),
    );
  });

  it("shows all available presets for an empty query and none for an unmatched query", () => {
    expect(searchProductImages("")).toEqual(PRODUCT_IMAGE_OPTIONS);
    expect(searchProductImages("unlisted product")).toEqual([]);
  });
});
