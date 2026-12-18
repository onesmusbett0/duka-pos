import type { Category } from "./db";
import { demoProducts } from "./seed";

export interface ProductImageOption {
  id: string;
  name: string;
  category: Category;
  imageSheet: string;
  imageIndex: number;
}

export const PRODUCT_IMAGE_OPTIONS: ProductImageOption[] = demoProducts().flatMap((product) => {
  if (!product.imageSheet || product.imageIndex === undefined) return [];
  return [{
    id: product.id,
    name: product.name,
    category: product.category,
    imageSheet: product.imageSheet,
    imageIndex: product.imageIndex,
  }];
});

export function searchProductImages(query: string): ProductImageOption[] {
  const search = query.trim().toLocaleLowerCase();
  if (!search) return PRODUCT_IMAGE_OPTIONS;
  return PRODUCT_IMAGE_OPTIONS.filter(({ name, category }) =>
    `${name} ${category}`.toLocaleLowerCase().includes(search),
  );
}
