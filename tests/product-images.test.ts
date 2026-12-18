import { describe, expect, it } from "vitest";
import { PRODUCT_IMAGE_OPTIONS, searchProductImages } from "../src/lib/productImages";

describe("product image picker search", () => {
  it("finds photo and illustration options by product name and English or Swahili terms", () => {
    expect(searchProductImages(" SOAP ")).toContainEqual(
      expect.objectContaining({
        name: "Geisha Soap 225g",
        imageSheet: "home",
        imageIndex: 0,
      }),
    );
    expect(searchProductImages("soap")).toContainEqual(
      expect.objectContaining({ name: "Bar soap", imageSheet: "illustration-home", imageIndex: 0 }),
    );
    expect(searchProductImages("UNGA")).toContainEqual(
      expect.objectContaining({ name: "Maize flour (unga)", imageSheet: "illustration-staples", imageIndex: 0 }),
    );
    expect(searchProductImages("sukuma")).toContainEqual(
      expect.objectContaining({ name: "Sukuma wiki", imageSheet: "illustration-produce", imageIndex: 5 }),
    );
    expect(searchProductImages("milk")).toContainEqual(
      expect.objectContaining({ name: "Brookside Milk 500ml", imageSheet: "fresh", imageIndex: 0 }),
    );
  });

  it("shows all available presets for an empty query and none for an unmatched query", () => {
    expect(searchProductImages("")).toEqual(PRODUCT_IMAGE_OPTIONS);
    expect(new Set(PRODUCT_IMAGE_OPTIONS.map(({ id }) => id)).size).toBe(PRODUCT_IMAGE_OPTIONS.length);
    expect(searchProductImages("unlisted product")).toEqual([]);
  });
});
