import { demoProducts } from "./seed";
import type { Category } from "./db";

export interface ProductImageOption {
  id: string;
  name: string;
  category: Category;
  imageSheet: string;
  imageIndex: number;
  searchTerms: string[];
}

const imageOptions: ProductImageOption[] = [
  { id: "milk", name: "Milk", category: "Fresh", imageSheet: "fresh", imageIndex: 0, searchTerms: ["maziwa", "dairy"] },
  { id: "bread", name: "Bread", category: "Fresh", imageSheet: "fresh", imageIndex: 1, searchTerms: ["mkate", "loaf"] },
  { id: "eggs", name: "Eggs", category: "Fresh", imageSheet: "fresh", imageIndex: 2, searchTerms: ["mayai", "egg"] },
  { id: "cola", name: "Cola drink", category: "Drinks", imageSheet: "fresh", imageIndex: 3, searchTerms: ["soda", "soft drink", "fizzy drink"] },
  { id: "orange-soda", name: "Orange soda", category: "Drinks", imageSheet: "fresh", imageIndex: 4, searchTerms: ["orange drink", "soda"] },
  { id: "water", name: "Bottled water", category: "Drinks", imageSheet: "fresh", imageIndex: 5, searchTerms: ["maji", "drinking water"] },
  { id: "yoghurt", name: "Yoghurt", category: "Fresh", imageSheet: "fresh", imageIndex: 6, searchTerms: ["yogurt", "dairy"] },
  { id: "spread", name: "Margarine or spread", category: "Fresh", imageSheet: "fresh", imageIndex: 7, searchTerms: ["butter", "siagi"] },
  { id: "mango-juice", name: "Mango juice", category: "Drinks", imageSheet: "fresh", imageIndex: 8, searchTerms: ["juice", "mango"] },

  { id: "maize-flour", name: "Maize flour (unga)", category: "Staples", imageSheet: "staples", imageIndex: 0, searchTerms: ["maize meal", "ugali flour", "posho"] },
  { id: "wheat-flour", name: "Wheat flour", category: "Staples", imageSheet: "staples", imageIndex: 1, searchTerms: ["ngano", "atta"] },
  { id: "sugar", name: "Sugar", category: "Staples", imageSheet: "staples", imageIndex: 2, searchTerms: ["sukari"] },
  { id: "rice", name: "Rice", category: "Staples", imageSheet: "staples", imageIndex: 3, searchTerms: ["mchele", "pishori"] },
  { id: "cooking-oil", name: "Cooking oil", category: "Staples", imageSheet: "staples", imageIndex: 4, searchTerms: ["mafuta", "vegetable oil"] },
  { id: "spread-tub", name: "Spread tub", category: "Staples", imageSheet: "staples", imageIndex: 5, searchTerms: ["margarine", "butter", "siagi"] },
  { id: "tea", name: "Tea leaves", category: "Staples", imageSheet: "staples", imageIndex: 6, searchTerms: ["chai", "tea bags"] },
  { id: "coffee", name: "Instant coffee", category: "Staples", imageSheet: "staples", imageIndex: 7, searchTerms: ["kahawa"] },
  { id: "salt", name: "Salt", category: "Staples", imageSheet: "staples", imageIndex: 8, searchTerms: ["chumvi"] },

  { id: "soap", name: "Bar soap", category: "Home", imageSheet: "home", imageIndex: 0, searchTerms: ["sabuni", "bathing soap"] },
  { id: "laundry-powder", name: "Laundry detergent", category: "Home", imageSheet: "home", imageIndex: 1, searchTerms: ["washing powder", "sabuni ya kufulia", "detergent"] },
  { id: "dishwashing-liquid", name: "Dishwashing liquid", category: "Home", imageSheet: "home", imageIndex: 2, searchTerms: ["dish soap", "sabuni ya vyombo"] },
  { id: "tissue", name: "Toilet tissue", category: "Home", imageSheet: "home", imageIndex: 3, searchTerms: ["toilet paper", "toilet roll", "tissue"] },
  { id: "toothpaste", name: "Toothpaste", category: "Home", imageSheet: "home", imageIndex: 4, searchTerms: ["dawa ya meno"] },
  { id: "matches", name: "Matches", category: "Home", imageSheet: "home", imageIndex: 5, searchTerms: ["kiberiti", "matchbox"] },
  { id: "candles", name: "Candles", category: "Home", imageSheet: "home", imageIndex: 6, searchTerms: ["mishumaa", "mshumaa"] },
  { id: "airtime", name: "Airtime", category: "Home", imageSheet: "home", imageIndex: 7, searchTerms: ["mobile credit", "top up"] },
  { id: "batteries", name: "Batteries", category: "Home", imageSheet: "home", imageIndex: 8, searchTerms: ["betri", "aa battery"] },

  { id: "spaghetti", name: "Spaghetti", category: "Pantry", imageSheet: "pantry", imageIndex: 0, searchTerms: ["pasta", "noodles"] },
  { id: "tomato-paste", name: "Tomato paste", category: "Pantry", imageSheet: "pantry", imageIndex: 1, searchTerms: ["nyanya", "tomato puree"] },
  { id: "beans", name: "Beans", category: "Pantry", imageSheet: "pantry", imageIndex: 2, searchTerms: ["maharagwe", "red beans"] },
  { id: "lentils", name: "Lentils", category: "Pantry", imageSheet: "pantry", imageIndex: 3, searchTerms: ["kamande", "dengu"] },
  { id: "peanut-butter", name: "Peanut butter", category: "Pantry", imageSheet: "pantry", imageIndex: 4, searchTerms: ["groundnut", "nut butter"] },
  { id: "biscuits", name: "Biscuits", category: "Pantry", imageSheet: "pantry", imageIndex: 5, searchTerms: ["biskuti", "cookies"] },
  { id: "cereal", name: "Breakfast cereal", category: "Pantry", imageSheet: "pantry", imageIndex: 6, searchTerms: ["corn flakes", "cereal"] },
  { id: "honey", name: "Honey", category: "Pantry", imageSheet: "pantry", imageIndex: 7, searchTerms: ["asali"] },
  { id: "jam", name: "Jam", category: "Pantry", imageSheet: "pantry", imageIndex: 8, searchTerms: ["preserve"] },

  { id: "tomato", name: "Tomato", category: "Fresh", imageSheet: "produce", imageIndex: 0, searchTerms: ["tomatoes", "nyanya"] },
  { id: "onion", name: "Red onion", category: "Fresh", imageSheet: "produce", imageIndex: 1, searchTerms: ["onions", "kitunguu"] },
  { id: "potato", name: "Potato", category: "Fresh", imageSheet: "produce", imageIndex: 2, searchTerms: ["potatoes", "viazi"] },
  { id: "banana", name: "Banana", category: "Fresh", imageSheet: "produce", imageIndex: 3, searchTerms: ["bananas", "ndizi"] },
  { id: "avocado", name: "Avocado", category: "Fresh", imageSheet: "produce", imageIndex: 4, searchTerms: ["avocados", "parachichi"] },
  { id: "sukuma-wiki", name: "Sukuma wiki", category: "Fresh", imageSheet: "produce", imageIndex: 5, searchTerms: ["kale", "collard greens", "greens"] },
  { id: "cabbage", name: "Cabbage", category: "Fresh", imageSheet: "produce", imageIndex: 6, searchTerms: ["kabichi"] },
  { id: "carrot", name: "Carrot", category: "Fresh", imageSheet: "produce", imageIndex: 7, searchTerms: ["carrots", "karoti"] },
  { id: "mango", name: "Mango", category: "Fresh", imageSheet: "produce", imageIndex: 8, searchTerms: ["mangoes", "embe"] },
];

const photoOptions: ProductImageOption[] = demoProducts().flatMap((product) => {
  if (!product.imageSheet || product.imageIndex === undefined) return [];
  return [{
    id: product.id,
    name: product.name,
    category: product.category,
    imageSheet: product.imageSheet,
    imageIndex: product.imageIndex,
    searchTerms: [],
  }];
});

const illustrationOptions = imageOptions.map((option) => ({
  ...option,
  imageSheet: `illustration-${option.imageSheet}`,
}));

export const PRODUCT_IMAGE_OPTIONS: ProductImageOption[] = [...photoOptions, ...illustrationOptions];

export function searchProductImages(query: string): ProductImageOption[] {
  const search = query.trim().toLocaleLowerCase();
  if (!search) return PRODUCT_IMAGE_OPTIONS;
  return PRODUCT_IMAGE_OPTIONS.filter(({ name, category, searchTerms }) =>
    `${name} ${category} ${searchTerms.join(" ")}`.toLocaleLowerCase().includes(search),
  );
}
