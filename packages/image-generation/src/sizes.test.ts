import { expect, test } from "bun:test"
import { Option } from "effect"
import { catalog, type CatalogModel, type OpenLicense } from "./catalog"
import { describeModels, fitOf, recommendSizes, withRecommendedSizes } from "./sizes"
import { defaultWorkflows } from "./defaults"

const GiB = 1024 ** 3
const models = catalog.filter(({ id }) => ["z-image-turbo", "qwen3-4b", "flux-decoder"].includes(id))
const recommend = (vram: number | null) => Object.fromEntries(recommendSizes(models, Option.fromNullable(vram)))

test("a size is recommended for the graphics card", () => {
  expect(recommend(16 * GiB)).toEqual({ "z-image-turbo": "int8", "qwen3-4b": "fp8", "flux-decoder": "full" })
  expect(recommend(24 * GiB)).toMatchObject({ "z-image-turbo": "full", "qwen3-4b": "full" })
  expect(recommend(8 * GiB)).toMatchObject({ "z-image-turbo": "nvfp4", "qwen3-4b": "fp4" })
})
test("before the graphics card is known, common sizes are recommended", () => {
  expect(recommend(null)).toEqual({ "z-image-turbo": "int8", "qwen3-4b": "fp8", "flux-decoder": "full" })
})
test("without a graphics card, or with a very small one, the smallest is recommended", () => {
  expect(recommend(0)).toEqual({ "z-image-turbo": "nvfp4", "qwen3-4b": "fp4", "flux-decoder": "full" })
  expect(recommend(2 * GiB)).toMatchObject({ "z-image-turbo": "nvfp4" })
})
test("a size that needs an add-on is never recommended", () => {
  const needsAddOn = new Set(catalog.flatMap(({ id, sizes }) => sizes.filter(({ loader }) => loader === "UnetLoaderGGUF").map(size => `${id}/${size.id}`)))
  expect(needsAddOn.size).toBeGreaterThan(0)
  for (let vram = 1; vram <= 48; vram++) for (const [model, size] of Object.entries(recommend(vram * GiB))) expect(needsAddOn.has(`${model}/${size}`)).toBe(false)
})
test("measured memory decides when there is one", () => {
  const size = models[0]!.sizes[0]
  expect(fitOf(size, 16 * GiB)).toBe("Tight")
  expect(fitOf({ ...size, vramBytes: 14 * GiB }, 16 * GiB)).toBe("Fits")
  expect(fitOf({ ...size, vramBytes: 30 * GiB }, 16 * GiB)).toBe("TooLarge")
})
test("a shipped workflow takes the recommended sizes", () => {
  const sizes = (vram: number) => withRecommendedSizes(defaultWorkflows[0]!.draft, Option.some(vram)).files.map(file => file._tag === "Listed" ? file.size : null)
  expect(sizes(16 * GiB)).toEqual(["int8", "fp8", "full"])
  expect(sizes(8 * GiB)).toEqual(["nvfp4", "fp4", "full"])
})
test("only open licenses are allowed", () => {
  const open: OpenLicense = "Apache 2.0"
  // @ts-expect-error Free to download, but not open.
  const closed: CatalogModel["license"] = "FLUX.1 [dev] Non-Commercial License"
  expect([open, closed].length).toBe(2)
})
test("a model's sizes say how they fit and whether an add-on is missing", () => {
  const sizes = (hasGguf: boolean, gpu = Option.some(16 * GiB)) => describeModels(gpu, hasGguf)[0]!.sizes
  expect(sizes(false).find(({ id }) => id === "q4")).toMatchObject({ needsAddOn: true, fit: Option.some("Fits") })
  expect(sizes(true).find(({ id }) => id === "q4")).toMatchObject({ needsAddOn: false })
  expect(sizes(false).find(({ id }) => id === "int8")).toMatchObject({ needsAddOn: false, filename: "z_image_turbo_int8_convrot.safetensors" })
  expect(sizes(false, Option.none())[0]!.fit).toEqual(Option.none())
  expect(sizes(false, Option.some(0))[0]!.fit).toEqual(Option.none())
})

test("workflows that share a model are given the same size of it", () => {
  const sizeIn = (workflow: string, vram: number) => withRecommendedSizes(defaultWorkflows.find(({ id }) => id === workflow)!.draft, Option.some(vram * GiB)).files.flatMap(file => file._tag === "Listed" && file.model === "qwen3-4b" ? [file.size] : [])
  for (const vram of [0, 6, 8, 12, 16, 24, 32]) expect(sizeIn("edit-image", vram)).toEqual(sizeIn("text-to-image", vram))
})
