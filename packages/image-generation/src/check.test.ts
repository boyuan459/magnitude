import { expect, test } from "bun:test"
import type { ApiGraph, WorkflowDraft } from "@magnitudedev/acn-protocol"
import { Either } from "effect"
import { catalogFiles } from "./catalog"
import { checkWorkflow, fillGraph } from "./check"
import { defaultWorkflows, shippedNodes } from "./defaults"
import { testFiles, testNodes, textToImage } from "./testing/text-to-image"

const problems = (draft: WorkflowDraft) => Either.match(checkWorkflow(draft, testNodes, testFiles), { onLeft: found => found, onRight: () => [] })
/** The workflow with some nodes changed, added or (null) taken out. */
const changed = (nodes: Readonly<Record<string, ApiGraph[string] | null>>, rest: Partial<WorkflowDraft> = {}): WorkflowDraft => ({
  ...textToImage, ...rest,
  graph: Object.fromEntries(Object.entries({ ...textToImage.graph, ...nodes }).filter((entry): entry is [string, ApiGraph[string]] => entry[1] !== null)),
})
const sampler = (inputs: Record<string, unknown>) => changed({ "3": { class_type: "KSampler", inputs: { ...textToImage.graph["3"]!.inputs, ...inputs } } })

test("a complete workflow passes, whether or not its files are downloaded", () => expect(problems(textToImage)).toEqual([]))

test("filling puts settings, files and their loaders into the graph", () => {
  const files = textToImage.files.map(file => file.id === "model" && file._tag === "Listed" ? { ...file, size: "q4" } : file)
  const settings = textToImage.settings.map(setting => setting._tag === "Text" ? { ...setting, value: "a \"cat\"\n🐈" } : setting)
  const graph = fillGraph({ ...textToImage, files, settings }, testFiles, { seed: 42, images: {} })
  expect(graph["28"]).toEqual({ class_type: "UnetLoaderGGUF", inputs: { weight_dtype: "default", unet_name: "z_q4.gguf" } })
  expect(graph["27"]?.inputs.text).toBe("a \"cat\"\n🐈")
  expect(graph["13"]?.inputs).toEqual({ width: 1024, height: 1024, batch_size: 1 })
  expect(graph["3"]?.inputs.seed).toBe(42)
})

test("a node ComfyUI doesn't have is named", () => {
  expect(problems(changed({ "50": { class_type: "MagicNode", inputs: {} } }))).toEqual([{ _tag: "UnknownNode", node: "50", classType: "MagicNode" }])
})
test("a paid cloud node is refused", () => {
  expect(problems(changed({ "50": { class_type: "PaidImage", inputs: {} } }))).toEqual([{ _tag: "PaidNode", node: "50", classType: "PaidImage" }])
})
test("a required input must be set, and an optional one needn't be", () => {
  const { steps: _, ...inputs } = textToImage.graph["3"]!.inputs
  expect(problems(changed({ "3": { class_type: "KSampler", inputs } }))).toEqual([{ _tag: "MissingInput", node: "3", input: "steps" }])
})
test("values must have the right type and be within limits", () => {
  for (const [input, value] of [["steps", 0], ["steps", 1.5], ["steps", "8"], ["cfg", 101], ["cfg", Number.NaN], ["sampler_name", "nope"], ["scheduler", "nope"]] as const) {
    expect(problems(sampler({ [input]: value }))).toMatchObject([{ _tag: "BadValue", node: "3", input }])
  }
})
test("a link needs an existing output of an accepted type", () => {
  for (const link of [["99", 0], ["28", 1], ["29", 0]]) expect(problems(sampler({ model: link }))).toMatchObject([{ _tag: "BadConnection", node: "3", input: "model" }])
  expect(problems(sampler({ model: "z" }))).toMatchObject([{ _tag: "BadConnection", node: "3", input: "model" }])
})
test("nodes can't feed themselves", () => {
  const sharpen = (image: unknown) => ({ class_type: "ImageSharpen", inputs: { image, sharpen_radius: 1, sigma: 1, alpha: 1 } })
  expect(problems(changed({ "50": sharpen(["51", 0]), "51": sharpen(["50", 0]) })).map(({ _tag }) => _tag)).toEqual(["Loop"])
  expect(problems(changed({ "50": sharpen(["8", 0]), "9": { class_type: "SaveImage", inputs: { images: ["50", 0], filename_prefix: "x" } } }))).toEqual([])
})
test("the output must be a node that saves images", () => {
  expect(problems({ ...textToImage, output: "8" })).toEqual([{ _tag: "NoImageOutput" }])
  expect(problems({ ...textToImage, output: "404" })).toEqual([{ _tag: "NoImageOutput" }])
})
test("a setting must point to an input that exists, alone, and within its limits", () => {
  const setting = (inputs: ReadonlyArray<{ node: string; input: string }>, value = 1) =>
    problems({ ...textToImage, settings: [...textToImage.settings, { _tag: "Number", id: "x", label: "X", inputs, min: 1, max: 5, step: 1, value }] })
  expect(setting([{ node: "99", input: "steps" }])).toMatchObject([{ _tag: "BrokenSetting", setting: "x" }])
  expect(setting([{ node: "3", input: "nothing" }])).toMatchObject([{ _tag: "BrokenSetting", setting: "x" }])
  expect(setting([])).toMatchObject([{ _tag: "BrokenSetting", setting: "x" }])
  expect(setting([{ node: "3", input: "seed" }])).toMatchObject([{ _tag: "BrokenSetting", setting: "x" }])
  expect(setting([{ node: "3", input: "steps" }], 9)).toMatchObject([{ _tag: "BrokenSetting", setting: "x" }])
})
test("a model file must be one Magnitude lists or one marked as the user's own", () => {
  const vae = (filename: string) => changed({ "29": { class_type: "VAELoader", inputs: { vae_name: filename } } }, { files: textToImage.files.slice(0, 2) })
  expect(problems(vae("ae.safetensors"))).toEqual([{ _tag: "UnknownFile", node: "29", input: "vae_name", filename: "ae.safetensors" }])
  expect(problems({ ...textToImage, files: [{ _tag: "Listed", id: "model", at: { node: "28", input: "unet_name" }, model: "made-up", size: "x" }, ...textToImage.files.slice(1)] }))
    .toMatchObject([{ _tag: "UnknownFile", node: "28", input: "unet_name" }])
  expect(problems({ ...textToImage, files: [...textToImage.files.slice(0, 2), { _tag: "LocalOnly", id: "decoder", at: { node: "29", input: "vae_name" }, filename: "mine.ckpt" }] })).toEqual([])
})
test("inputs that grow or change with a choice are checked too", () => {
  const batch = (inputs: Record<string, unknown>) => problems(changed({ "50": { class_type: "BatchImagesNode", inputs } }))
  expect(batch({ "images.image0": ["8", 0] })).toEqual([])
  expect(batch({})).toEqual([{ _tag: "MissingInput", node: "50", input: "images.image0" }])
  expect(batch({ "images.image0": ["28", 0] })).toMatchObject([{ _tag: "BadConnection", input: "images.image0" }])
  const resize = (inputs: Record<string, unknown>) => problems(changed({ "50": { class_type: "ResizeImageMaskNode", inputs: { input: ["8", 0], ...inputs } } }))
  expect(resize({ resize_type: "scale by multiplier", "resize_type.multiplier": 2 })).toEqual([])
  expect(resize({ resize_type: "scale by multiplier" })).toEqual([{ _tag: "MissingInput", node: "50", input: "resize_type.multiplier" }])
  expect(resize({ resize_type: "sideways" })).toMatchObject([{ _tag: "BadValue", input: "resize_type" }])
})
test("an input picture that isn't chosen yet doesn't make a workflow invalid", () => {
  expect(problems(changed({ "50": { class_type: "LoadImage", inputs: {} } }, {
    settings: [...textToImage.settings, { _tag: "Image", id: "picture", label: "Picture", inputs: [{ node: "50", input: "image" }], value: null }],
  }))).toEqual([])
})

test("a missing loader is reported as a missing node, not as a wrong model", () => {
  const { UNETLoader: _, ...without } = testNodes
  const problems = Either.getOrThrow(Either.flip(checkWorkflow(textToImage, without, testFiles)))
  expect(problems).toEqual([{ _tag: "UnknownNode", node: "28", classType: "UNETLoader" }])
})

test("a model needs the decoder and the kind of text encoder made for it", () => {
  const image = defaultWorkflows.find(({ id }) => id === "text-to-image")!.draft
  const using = (models: Readonly<Record<string, readonly [string, string]>>, graph = image.graph): WorkflowDraft => ({
    ...image, graph, files: image.files.map(file => { const other = models[file.id]; return other && file._tag === "Listed" ? { ...file, model: other[0], size: other[1] } : file }),
  })
  const found = (draft: WorkflowDraft) => Either.match(checkWorkflow(draft, shippedNodes, catalogFiles), { onLeft: found => found, onRight: () => [] })
  expect(found(using({ decoder: ["flux2-decoder", "full"] }))).toEqual([
    { _tag: "Mismatch", node: "29", input: "vae_name", detail: "z-image-turbo only works with flux-decoder, not with flux2-decoder." },
  ])
  const klein = using({ model: ["flux2-klein-4b", "fp8"], decoder: ["flux2-decoder", "full"] })
  expect(found(klein)).toMatchObject([{ _tag: "Mismatch", node: "30", input: "type" }])
  expect(found({ ...klein, graph: { ...klein.graph, "30": { class_type: "CLIPLoader", inputs: { type: "flux2" } } } })).toEqual([])
})
test("a decoder Magnitude doesn’t know may be the right one", () => {
  const image = defaultWorkflows.find(({ id }) => id === "text-to-image")!.draft
  const files = image.files.map(file => file.id === "decoder" ? { _tag: "LocalOnly" as const, id: file.id, at: file.at, filename: "mine.safetensors" } : file)
  expect(Either.isRight(checkWorkflow({ ...image, files }, shippedNodes, catalogFiles))).toBe(true)
})
