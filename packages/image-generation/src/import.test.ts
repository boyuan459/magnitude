import { expect, test } from "bun:test"
import { Either } from "effect"
import { catalog, catalogFiles } from "./catalog"
import { checkWorkflow, fillGraph } from "./check"
import { defaultWorkflows, shippedNodes } from "./defaults"
import { readWorkflowFile } from "./import"

const shipped = defaultWorkflows[0]!.draft
/** What ComfyUI's "Export (API)" gives for the shipped workflow. */
const exported = () => {
  const graph = structuredClone(fillGraph(shipped, catalogFiles, { seed: 1125899906842624, images: {} })) as Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: unknown }>
  for (const node of Object.values(graph)) node._meta = { title: node.class_type }
  graph["27"]!.inputs.text = "a red fox"
  return graph
}
const read = (graph: unknown, nodes = shippedNodes) => readWorkflowFile(typeof graph === "string" ? graph : JSON.stringify(graph), nodes, catalog)
const drafted = (graph: unknown, nodes = shippedNodes) => Either.getOrThrow(read(graph, nodes))
const refusal = (graph: unknown) => Either.getOrThrow(Either.flip(read(graph)))

test("an API-format file becomes a valid workflow with its prompt, size, count, seed and models", () => {
  const draft = drafted(exported())
  expect(Either.isRight(checkWorkflow(draft, shippedNodes, catalogFiles))).toBe(true)
  expect(draft.settings.map(({ _tag, value }) => [_tag, value])).toEqual([["Text", "a red fox"], ["Size", { width: 1024, height: 1024 }], ["Number", 1], ["Seed", null]])
  expect(draft.settings[0]).toMatchObject({ inputs: [{ node: "27", input: "text" }] })
  expect(draft.files.map(file => file._tag === "Listed" ? [file.at.node, file.model, file.size] : file)).toEqual([["28", "z-image-turbo", "int8"], ["29", "flux-decoder", "full"], ["30", "qwen3-4b", "fp8"]])
  expect(draft.output).toBe("9")
  // Settings and files hold the values, so the graph doesn't repeat them.
  expect(draft.graph["27"]!.inputs).not.toHaveProperty("text")
  expect(draft.graph["28"]!.inputs).not.toHaveProperty("unet_name")
})

test("a model Magnitude doesn't offer is used only if ComfyUI has it, whatever its folder", () => {
  const graph = exported()
  graph["28"]!.inputs.unet_name = "mine/my-model.ckpt"
  const draft = drafted(graph)
  expect(draft.files[0]).toMatchObject({ _tag: "LocalOnly", filename: "mine/my-model.ckpt" })
  expect(Either.isRight(checkWorkflow(draft, shippedNodes, catalogFiles))).toBe(true)
})

test("an offered model in a subfolder is still recognised", () => {
  const graph = exported()
  graph["29"]!.inputs.vae_name = "flux\\ae.safetensors"
  expect(drafted(graph).files[1]).toMatchObject({ _tag: "Listed", model: "flux-decoder" })
})

test.each(["../../secrets.safetensors", "a/../../b.safetensors", "/etc/model.safetensors", "C:\\models\\x.safetensors", "..\\x.ckpt"])("the file name %s is refused, because it leaves the models folder", (name) => {
  const graph = exported()
  graph["28"]!.inputs.unet_name = name
  expect(refusal(graph)).toEqual({ _tag: "UnsafeFileName", filename: name })
})

test("ComfyUI's ordinary format is told apart from files that aren't workflows", () => {
  expect(refusal({ last_node_id: 9, nodes: [{ id: 3, type: "KSampler" }], links: [], version: 0.4 })).toEqual({ _tag: "OrdinaryFormat" })
  for (const other of ["not json", "[]", "{}", "null", "3", { a: { b: 1 } }]) expect(refusal(other)).toEqual({ _tag: "NotAWorkflow" })
})

test("a workflow that saves no picture is refused", () => {
  const { "9": _, ...rest } = exported()
  expect(refusal(rest)).toEqual({ _tag: "NoImageOutput" })
})

test("paid and unknown nodes are left for the check, which names them", () => {
  const nodes = { ...shippedNodes, CloudUpscale: { ...shippedNodes.VAEDecode!, api_node: true } }
  const graph = { ...exported(), "50": { class_type: "CloudUpscale", inputs: {} }, "51": { class_type: "FancyNode", inputs: { file: "x.safetensors" } } }
  const checked = checkWorkflow(drafted(graph, nodes), nodes, catalogFiles)
  expect(Either.isLeft(checked) && checked.left).toEqual([{ _tag: "PaidNode", node: "50", classType: "CloudUpscale" }, { _tag: "UnknownNode", node: "51", classType: "FancyNode" }])
})

test("the prompt is the one that feeds the picture, not the negative one", () => {
  const graph = exported()
  graph["33"] = { class_type: "CLIPTextEncode", inputs: { clip: ["30", 0], text: "blurry" } }
  const reordered = { "33": graph["33"], ...graph }
  expect(drafted(reordered).settings[0]).toMatchObject({ value: "a red fox", inputs: [{ node: "27", input: "text" }] })
  expect(drafted(reordered).graph["33"]!.inputs.text).toBe("blurry")
})

test("a size or seed that comes from another node stays connected", () => {
  const graph = exported()
  graph["60"] = { class_type: "PrimitiveInt", inputs: { value: 512 } }
  graph["13"]!.inputs.width = ["60", 0]
  graph["3"]!.inputs.seed = ["60", 0]
  const nodes = { ...shippedNodes, PrimitiveInt: { ...shippedNodes.VAEDecode!, input: { required: { value: ["INT", {}] }, optional: {} }, output: ["INT"] } }
  const draft = drafted(graph, nodes)
  expect(draft.settings.map(({ _tag }) => _tag)).toEqual(["Text", "Number"])
  expect(draft.graph["13"]!.inputs.width).toEqual(["60", 0])
})

test("a node that passes both prompts on doesn't lead to the negative one", () => {
  const graph = exported()
  graph["33"] = { class_type: "CLIPTextEncode", inputs: { clip: ["30", 0], text: "blurry" } }
  graph["70"] = { class_type: "Both", inputs: { negative: ["33", 0], positive: ["27", 0] } }
  graph["3"]!.inputs.positive = ["70", 0]
  const nodes = { ...shippedNodes, Both: { ...shippedNodes.VAEDecode!, input: { required: { negative: ["CONDITIONING"], positive: ["CONDITIONING"] }, optional: {} }, output: ["CONDITIONING", "CONDITIONING"] } }
  expect(drafted(graph, nodes).settings[0]).toMatchObject({ value: "a red fox" })
})
