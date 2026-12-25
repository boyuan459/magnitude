import { ApiGraph, type GraphNode, type InputRef, type WorkflowDraft, type WorkflowFile, type WorkflowImportFault, WorkflowSetting } from "@magnitudedev/acn-protocol"
import { Either, Option, Schema } from "effect"
import { type CatalogModel, fileNameOf } from "./catalog"
import { inputSpecs, isLink, MODEL_FILE, settingInputs } from "./check"
import type { NodeDescriptions } from "./comfy-client"

/** The most images one run makes, as in the shipped workflows. */
const MAX_COUNT = 8

const leavesFolder = (filename: string) => /^([\\/]|[a-z]:)/i.test(filename) || filename.split(/[\\/]/).includes("..")

/** The graph without values that a setting or file now holds. */
const withoutInputs = (graph: ApiGraph, refs: ReadonlyArray<InputRef>): ApiGraph =>
  Object.fromEntries(Object.entries(graph).map(([id, node]): [string, GraphNode] => {
    const held = new Set(refs.filter(ref => ref.node === id).map(({ input }) => input))
    return [id, { ...node, inputs: Object.fromEntries(Object.entries(node.inputs).filter(([input]) => !held.has(input))) }]
  }))

const parse = (text: string): Either.Either<ApiGraph, WorkflowImportFault> => {
  const json = Option.getOrUndefined(Schema.decodeUnknownOption(Schema.parseJson(Schema.Record({ key: Schema.String, value: Schema.Unknown })))(text))
  if (json !== undefined && Array.isArray(json.nodes)) return Either.left({ _tag: "OrdinaryFormat" })
  const graph = Option.filter(Schema.decodeUnknownOption(ApiGraph)(json), graph => Object.keys(graph).length > 0)
  return Either.fromOption(graph, () => ({ _tag: "NotAWorkflow" }))
}

/**
 * Reads a file in ComfyUI's API format: finds the model files it loads and the inputs the page's settings can set.
 * Whether ComfyUI can run it is for `checkWorkflow` to say.
 */
export const readWorkflowFile = (text: string, nodes: NodeDescriptions, models: ReadonlyArray<CatalogModel>): Either.Either<WorkflowDraft, WorkflowImportFault> => Either.gen(function* () {
  const graph = yield* parse(text)
  const described = Object.entries(graph).flatMap(([id, node]) => {
    const description = Object.hasOwn(nodes, node.class_type) ? nodes[node.class_type] : undefined
    return description === undefined ? [] : [{ id, node, output: description.output, savesImages: description.output_node, specs: inputSpecs(description, node.inputs) }]
  })
  /** The set inputs of a type, by name, that no other node feeds. */
  const literals = (type: string) => described.flatMap(({ id, node, specs, output }) => [...specs].flatMap(([input, spec]) => {
    const value = node.inputs[input]
    return spec.type !== type || value === undefined || isLink(value) ? [] : [{ ref: { node: id, input }, value, limits: spec.limits, output }]
  }))

  const output = described.find(({ node }) => node.class_type === "SaveImage")
    ?? described.find(({ savesImages, specs }) => savesImages && [...specs.values()].some(({ type }) => type === "IMAGE"))
  if (output === undefined) return yield* Either.left({ _tag: "NoImageOutput" } satisfies WorkflowImportFault)

  const files: WorkflowFile[] = []
  for (const { ref, value, limits } of literals("COMBO")) {
    if (typeof value !== "string" || !MODEL_FILE.test(value) || limits.image_upload === true) continue
    if (leavesFolder(value)) return yield* Either.left({ _tag: "UnsafeFileName", filename: value } satisfies WorkflowImportFault)
    const name = value.slice(Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\")) + 1)
    const id = `file-${files.length + 1}`
    const listed = models.flatMap(model => model.sizes.map(size => ({ model, size }))).find(({ size }) => fileNameOf(size) === name && size.loader === graph[ref.node]!.class_type)
    files.push(listed === undefined ? { _tag: "LocalOnly", id, at: ref, filename: value } : { _tag: "Listed", id, at: ref, model: listed.model.id, size: listed.size.id })
  }

  /** The nearest text that feeds an input, following connections back. */
  const textFeeding = (start: unknown): ReadonlyArray<{ readonly ref: InputRef; readonly value: string }> => {
    const queue = isLink(start) ? [start[0]] : []
    const seen = new Set(queue)
    const texts = literals("STRING").filter(({ limits }) => limits.multiline === true)
    for (const id of queue) {
      const found = texts.flatMap(({ ref, value }) => ref.node === id && typeof value === "string" ? [{ ref, value }] : [])
      if (found.length > 0) return found
      // Some nodes pass both prompts on.
      for (const [input, value] of Object.entries(graph[id]?.inputs ?? {})) if (!input.startsWith("negative") && isLink(value) && !seen.has(value[0])) { seen.add(value[0]); queue.push(value[0]) }
    }
    return []
  }
  const prompts = ["positive", "conditioning"].map(input => described.flatMap(({ node }) => textFeeding(node.inputs[input]))).find(found => found.length > 0) ?? []
  const prompt = prompts.find(({ value }) => value !== "") ?? prompts[0]
  // Two samplers can share a prompt, and one node can take it twice.
  const promptInputs = [...new Map(prompts.filter(({ value }) => value === prompt?.value).map(({ ref }) => [`${ref.node} ${ref.input}`, ref])).values()]

  const latents = literals("INT").filter(({ output }) => output.includes("LATENT"))
  const sizes = latents.filter(({ ref }) => ref.input === "width").flatMap((width) => {
    const height = latents.find(({ ref }) => ref.node === width.ref.node && ref.input === "height")
    return height === undefined ? [] : [{ width, height }]
  })
  const same = sizes.filter(({ width, height }) => width.value === sizes[0]!.width.value && height.value === sizes[0]!.height.value)
  const counts = latents.filter(({ ref, value }) => ref.input === "batch_size" && typeof value === "number" && value >= 1 && value <= MAX_COUNT)
  const seeds = literals("INT").filter(({ ref }) => ref.input === "seed" || ref.input === "noise_seed")
  const pictures = literals("COMBO").filter(({ limits }) => limits.image_upload === true)

  const candidates: ReadonlyArray<unknown> = [
    ...(prompt === undefined ? [] : [{ _tag: "Text", id: "prompt", label: "Prompt", inputs: promptInputs, value: prompt.value }]),
    ...pictures.map(({ ref }, index) => ({ _tag: "Image", id: `picture-${index + 1}`, label: pictures.length === 1 ? "Picture" : `Picture ${index + 1}`, inputs: [ref], value: null })),
    ...(same.length === 0 ? [] : [{ _tag: "Size", id: "size", label: "Size", width: same.map(({ width }) => width.ref), height: same.map(({ height }) => height.ref), value: { width: same[0]!.width.value, height: same[0]!.height.value } }]),
    ...(counts.length === 0 ? [] : [{ _tag: "Number", id: "count", label: "Images", inputs: counts.filter(({ value }) => value === counts[0]!.value).map(({ ref }) => ref), min: 1, max: MAX_COUNT, step: 1, value: counts[0]!.value }]),
    ...(seeds.length === 0 ? [] : [{ _tag: "Seed", id: "seed", label: "Seed", inputs: seeds.map(({ ref }) => ref), value: null }]),
  ]
  // A value the page can't show, such as a size of 0, stays in the graph for the check to judge.
  const settings = candidates.flatMap(candidate => Option.toArray(Schema.decodeUnknownOption(WorkflowSetting)(candidate)))
  return { graph: withoutInputs(graph, [...files.map(({ at }) => at), ...settings.flatMap(settingInputs)]), settings, files, output: output.id }
})
