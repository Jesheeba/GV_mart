import { describe, expect, it } from "vitest"
import { fullProductName, matchesAllWords, productExtraParts, productMatchesQuery, productSearchLabel } from "./productSearch"

// Real rows from the 2026-11-03 spreadsheet import (live DB, read 2026-11-26).
const imported = (model: string, name: string) => ({ name, brands: { name: "RO (spreadsheet import)" }, models: { name: model } })
const rop2090Blue = imported("2090 BLUE", "ROP 2090 BLUE")
const ropRomaBlue = imported("ROMA BLUE", "ROP ROMA BLUE")
const ropDolphin = imported("DOLPHIN", "ROP DOLPHIN")
const kent = { name: "Grand Plus RO", brands: { name: "Kent" }, models: { name: "Grand" } }

const spares = ["ROS ADAPTER ACCORD 24V SMBS 2.5A", "ROS ADAPTER ACCORD 24V SMPS", "ROS ADAPTER ACCORD 36V SMPS", 'ROS ALKALINE FILTER 10"', "ROS BODY CONNECTOR H1/4"]

describe("picker-search A1: multi-word spare search", () => {
  it("'ros adapter 24v' finds both 24V adapters only", () => {
    expect(spares.filter((s) => matchesAllWords(s, "ros adapter 24v"))).toEqual(["ROS ADAPTER ACCORD 24V SMBS 2.5A", "ROS ADAPTER ACCORD 24V SMPS"])
  })
  it("words match in any order", () => {
    expect(spares.filter((s) => matchesAllWords(s, "smps 36v"))).toEqual(["ROS ADAPTER ACCORD 36V SMPS"])
  })
  it("punctuation in names is searchable (10\", H1/4)", () => {
    expect(spares.filter((s) => matchesAllWords(s, 'filter 10"'))).toEqual(['ROS ALKALINE FILTER 10"'])
    expect(spares.filter((s) => matchesAllWords(s, "h1/4"))).toEqual(["ROS BODY CONNECTOR H1/4"])
  })
})

describe("picker-search A2: multi-word product search", () => {
  it("'rop blue' finds both blue products, skipping the words in between", () => {
    expect([rop2090Blue, ropRomaBlue, ropDolphin].filter((p) => productMatchesQuery(p, "rop blue"))).toEqual([rop2090Blue, ropRomaBlue])
  })
  it("brand name still surfaces its products", () => {
    expect(productMatchesQuery(kent, "kent")).toBe(true)
  })
  it("no match returns false", () => {
    expect(productMatchesQuery(ropDolphin, "kent")).toBe(false)
  })
})

describe("picker-search edge cases: query whitespace and case", () => {
  it("empty / whitespace-only query matches everything", () => {
    expect(matchesAllWords("anything", "")).toBe(true)
    expect(matchesAllWords("anything", "   \t ")).toBe(true)
  })
  it("A5: spaces between words (single, double, leading, trailing) never block a match", () => {
    expect(matchesAllWords("ROS ANTI SCALE BALL", " anti  scale ")).toBe(true)
  })
  it("case-insensitive", () => {
    expect(matchesAllWords("ROS ANTI SCALE BALL", "Anti BALL")).toBe(true)
  })
})

describe("picker-search A3/A4: product labels", () => {
  it("A3: spreadsheet-import product shows its name once, without the placeholder brand", () => {
    expect(productSearchLabel(rop2090Blue)).toBe("ROP 2090 BLUE")
  })
  it("product-one-name AC2: name, then model, then brand, as one name", () => {
    expect(productSearchLabel({ name: "RO Purifier", brands: { name: "Kent" }, models: { name: "Grand" } })).toBe("RO Purifier Grand Kent")
  })
  it("model already inside the product name is not repeated, brand kept", () => {
    expect(productSearchLabel(kent)).toBe("Grand Plus RO Kent")
  })
  it("no brand/model → just the name", () => {
    expect(productSearchLabel({ name: "Loose item" })).toBe("Loose item")
  })
})

describe("picker-search A3: cart card subtitle (productExtraParts)", () => {
  it("spreadsheet-import line shows no brand/model (only category is added by the card)", () => {
    expect(productExtraParts("ROP 2090 BLUE", "RO (spreadsheet import)", "2090 BLUE")).toEqual([])
  })
  it("real brand/model kept; '—' fillers dropped", () => {
    expect(productExtraParts("RO Purifier", "Kent", "Grand")).toEqual(["Kent", "Grand"])
    expect(productExtraParts("Loose item", "—", "—")).toEqual([])
  })
})

// complaint-product-first (build-docs/features/complaint-product-first.md): the New Complaint
// "New" tab searches products directly, so a brand name or a model name alone must find them.
describe("complaint-product-first search", () => {
  it("AC1 a model name alone finds the product", () => {
    expect(productMatchesQuery(ropDolphin, "dolphin")).toBe(true)
    expect(productMatchesQuery(rop2090Blue, "2090")).toBe(true)
  })
  it("AC1 a real brand name alone finds its products", () => {
    expect(productMatchesQuery(kent, "kent")).toBe(true)
    expect(productMatchesQuery(ropDolphin, "kent")).toBe(false)
  })
  it("AC1 empty query lists everything (open-on-focus shows the full list)", () => {
    expect([rop2090Blue, ropRomaBlue, ropDolphin, kent].filter((p) => productMatchesQuery(p, "  "))).toHaveLength(4)
  })
})

// product-categories Phase 2 (build-docs/features/product-categories.md): every picker shows the
// category and finds products by it.
describe("product-categories in pickers", () => {
  const softener = { ...ropDolphin, product_categories: { name: "Softener" } }
  const kentDomestic = { ...kent, product_categories: { name: "Domestic RO" } }
  it("the label is only the product name; the category stays searchable (owner 2026-12-24, replaces AC8's suffix)", () => {
    expect(productSearchLabel(softener)).toBe("ROP DOLPHIN")
    expect(productSearchLabel(kentDomestic)).toBe("Grand Plus RO Kent")
  })
  it("AC8 no category (Not set) leaves the label unchanged", () => {
    expect(productSearchLabel(ropDolphin)).toBe("ROP DOLPHIN")
    expect(productSearchLabel({ ...ropDolphin, product_categories: null })).toBe("ROP DOLPHIN")
  })
  it("AC8 typing the category finds the product, alone or with other words", () => {
    expect(productMatchesQuery(softener, "softener")).toBe(true)
    expect(productMatchesQuery(kentDomestic, "domestic kent")).toBe(true)
    expect(productMatchesQuery(ropDolphin, "softener")).toBe(false)
  })
})

describe("product-one-name AC2: fullProductName", () => {
  it("a name that already holds everything is shown once", () => {
    expect(fullProductName("Grand RO Kent", "Kent", "Grand RO Kent")).toBe("Grand RO Kent")
  })
  it("brand already inside the model is not repeated", () => {
    expect(fullProductName("Purifier", "Kent", "Kent Grand")).toBe("Purifier Kent Grand")
  })
  it("the import placeholder brand and empty parts never show", () => {
    expect(fullProductName("ROP 2090 BLUE", "RO (spreadsheet import)", "2090 BLUE")).toBe("ROP 2090 BLUE")
    expect(fullProductName("Loose item", null, null)).toBe("Loose item")
  })
})
