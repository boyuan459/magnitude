import { type ApiGraph, type GraphNode, GraphLink, type InputRef, type WorkflowDraft, type WorkflowFile, type WorkflowProblem, type WorkflowSetting } from "@magnitudedev/acn-protocol"
import { Array as Arr, Brand, Either, Option, Schema } from "effect"
import type { NodeDescription, NodeDescriptions } from "./comfy-client"

/** What a model that makes pictures was made to work with. */
export interface ModelPartners {
  /** The listed model that turns its results into pictures. */
  readonly decoder: string
  /** The `type` ComfyUI's text encoder loader must have. */
  readonly textEncoderType: string
}

/** The file and loader node of a listed model's size; none when Magnitude doesn't list it. */
export type KnownFiles = (model: string, size: string) => Option.Option<{ readonly filename: string; readonly loader: string; readonly partners?: ModelPartners | undefined }>

/** A workflow `checkWorkflow` accepted. Only such a workflow can be stored or run. */
export type ValidWorkflow = WorkflowDraft & Brand.Brand<"ValidWorkflow">
const ValidWorkflow = Brand.nominal<ValidWorkflow>()

/** What a run supplies for settings that leave a value open. */
export interface RunValues {
  readonly seed: number
  /** ComfyUI's name for each input picture, by picture ID. */
  readonly images: Readonly<Record<string, string>>
}

export const isLink = Schema.is(GraphLink)
export const MODEL_FILE = /\.(safetensors|sft|gguf|ckpt|pt|pt2|pth|bin|pkl)$/i

export const settingInputs = (setting: WorkflowSetting): ReadonlyArray<InputRef> =>
  setting._tag === "Size" ? [...setting.width, ...setting.height] : setting.inputs

const settingValues = (setting: WorkflowSetting, run: RunValues): ReadonlyArray<readonly [InputRef, unknown]> => {
  switch (setting._tag) {
    case "Size": return [...setting.width.map(ref => [ref, setting.value.width] as const), ...setting.height.map(ref => [ref, setting.value.height] as const)]
    case "Seed": return setting.inputs.map(ref => [ref, setting.value ?? run.seed] as const)
    case "Image": {
      const name = setting.value === null ? undefined : run.images[setting.value]
      return name === undefined ? [] : setting.inputs.map(ref => [ref, name] as const)
    }
    default: return setting.inputs.map(ref => [ref, setting.value] as const)
  }
}

const fileValue = (file: WorkflowFile, known: KnownFiles): Option.Option<{ readonly filename: string; readonly loader: Option.Option<string> }> =>
  file._tag === "LocalOnly"
    ? Option.some({ filename: file.filename, loader: Option.none() })
    : Option.map(known(file.model, file.size), ({ filename, loader }) => ({ filename, loader: Option.some(loader) }))

/** The graph ComfyUI runs: the stored one with each setting's value and each model file put in. */
export const fillGraph = (draft: WorkflowDraft, known: KnownFiles, run: RunValues): ApiGraph => {
  const nodes: Record<string, GraphNode> = { ...draft.graph }
  const put = ({ node, input }: InputRef, value: unknown, loader: Option.Option<string>) => {
    const current = nodes[node]
    if (current !== undefined) nodes[node] = { class_type: Option.getOrElse(loader, () => current.class_type), inputs: { ...current.inputs, [input]: value } }
  }
  for (const file of draft.files) Option.map(fileValue(file, known), ({ filename, loader }) => put(file.at, filename, loader))
  for (const setting of draft.settings) for (const [ref, value] of settingValues(setting, run)) put(ref, value, Option.none())
  return nodes
}

interface InputSpec { readonly type: unknown; readonly limits: Readonly<Record<string, unknown>>; readonly required: boolean }

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {}

/** ComfyUI's `[type or choices, limits]` with a list of choices read as a COMBO. */
const specOf = (raw: unknown, required: boolean): InputSpec => {
  const [type, limits] = Array.isArray(raw) ? raw : [raw]
  return Array.isArray(type) ? { type: "COMBO", limits: { ...record(limits), options: type }, required } : { type, limits: record(limits), required }
}

/** The inputs a node has given what's set on it: some grow a numbered list, and some depend on another's choice. */
export const inputSpecs = (description: Pick<NodeDescription, "input">, set: Readonly<Record<string, unknown>>): ReadonlyMap<string, InputSpec> => {
  const specs = new Map<string, InputSpec>()
  const add = (groups: Readonly<Record<string, unknown>>, prefix: string) => {
    for (const [group, required] of [["required", true], ["optional", false]] as const) {
      for (const [key, raw] of Object.entries(record(groups[group]))) {
        const name = `${prefix}${key}`
        const spec = specOf(raw, required)
        if (spec.type === "COMFY_AUTOGROW_V3") {
          const template = record(spec.limits.template)
          const element = Object.values({ ...record(record(template.input).optional), ...record(record(template.input).required) })[0]
          const least = typeof template.min === "number" ? template.min : 0
          const names = new Set(Object.keys(set).filter(input => input.startsWith(`${name}.`)))
          for (let index = 0; index < least; index++) names.add(`${name}.${String(template.prefix ?? "")}${index}`)
          for (const input of names) specs.set(input, specOf(element, required))
        } else if (spec.type === "COMFY_DYNAMICCOMBO_V3") {
          const options = Array.isArray(spec.limits.options) ? spec.limits.options.map(record) : []
          specs.set(name, { type: "COMBO", limits: { options: options.map(option => option.key) }, required })
          const chosen = options.find(option => option.key === set[name])
          if (chosen !== undefined) add(record(chosen.inputs), `${name}.`)
        } else specs.set(name, spec)
      }
    }
  }
  add(description.input, "")
  return specs
}

const typeNames = (type: unknown): ReadonlyArray<string> => typeof type === "string" ? type.split(",").map(name => name.trim()) : ["COMBO"]
const accepts = (input: unknown, output: unknown): boolean => {
  const wanted = typeNames(input)
  const given = typeNames(output)
  // Like ComfyUI, leave types that depend on other connections to it.
  return [...wanted, ...given].some(name => name === "*" || name.startsWith("COMFY_")) || wanted.some(name => given.includes(name))
}

/** What a literal should have been, or none when it's fine. */
const valueFault = ({ type, limits }: InputSpec, value: unknown): Option.Option<string> => {
  const { min, max } = limits
  const range = `${typeof min === "number" ? ` from ${min}` : ""}${typeof max === "number" ? ` to ${max}` : ""}`
  const inRange = (number: number) => (typeof min !== "number" || number >= min) && (typeof max !== "number" || number <= max)
  const fault = (fine: boolean, expected: string) => fine ? Option.none() : Option.some(expected)
  const names = typeNames(type)
  if (names.includes("COMBO")) {
    // Uploaded pictures aren't in the list ComfyUI gave when it started.
    if (limits.image_upload === true || !Array.isArray(limits.options)) return fault(typeof value === "string", "a file name")
    const options: ReadonlyArray<unknown> = limits.options
    return fault(options.includes(value), `one of: ${options.slice(0, 40).join(", ")}`)
  }
  const number = typeof value === "number" && Number.isFinite(value) && inRange(value)
  if (names.includes("FLOAT")) return fault(number, `a number${range}`)
  if (names.includes("INT")) return fault(number && Number.isInteger(value), `a whole number${range}`)
  if (names.includes("STRING")) return fault(typeof value === "string", "text")
  if (names.includes("BOOLEAN")) return fault(typeof value === "boolean", "true or false")
  return Option.none()
}
const LITERAL_TYPES = new Set(["COMBO", "FLOAT", "INT", "STRING", "BOOLEAN"])
const takesLiteral = (type: unknown) => typeNames(type).some(name => name === "*" || name.startsWith("COMFY_") || LITERAL_TYPES.has(name))

const at = ({ node, input }: InputRef) => `${node} ${input}`

/** A node that takes part in a loop, if any does. */
const findLoop = (graph: ApiGraph): Option.Option<string> => {
  const done = new Set<string>()
  const entered = new Set<string>()
  for (const start of Object.keys(graph)) {
    const stack: Array<{ readonly node: string; readonly feeds: Array<string> }> = []
    const enter = (node: string) => {
      entered.add(node)
      stack.push({ node, feeds: Object.values(graph[node]!.inputs).flatMap(value => isLink(value) && Object.hasOwn(graph, value[0]) ? [value[0]] : []) })
    }
    if (!done.has(start)) enter(start)
    while (stack.length > 0) {
      const top = stack.at(-1)!
      const next = top.feeds.pop()
      if (next === undefined) { stack.pop(); entered.delete(top.node); done.add(top.node) }
      else if (entered.has(next)) return Option.some(next)
      else if (!done.has(next)) enter(next)
    }
  }
  return Option.none()
}

/** Listed models whose partners aren't in the workflow. ComfyUI only finds out halfway through a run. */
const mismatches = (draft: WorkflowDraft, graph: ApiGraph, known: KnownFiles): ReadonlyArray<WorkflowProblem> => {
  const loadedBy = (loader: string) => draft.files.filter(({ at }) => graph[at.node]?.class_type === loader)
  const decoders = loadedBy("VAELoader"), encoders = loadedBy("CLIPLoader")
  return draft.files.flatMap((file): ReadonlyArray<WorkflowProblem> => {
    const partners = file._tag === "Listed" ? Option.getOrUndefined(known(file.model, file.size))?.partners : undefined
    if (file._tag !== "Listed" || partners === undefined) return []
    // Files Magnitude doesn't know may be right.
    const wrong = decoders.flatMap(decoder => decoder._tag === "Listed" ? [decoder] : [])
    const decoder = wrong.length === decoders.length && !wrong.some(({ model }) => model === partners.decoder) ? wrong[0] : undefined
    const types = encoders.map(({ at }) => graph[at.node]?.inputs.type)
    const encoder = types.includes(partners.textEncoderType) ? undefined : encoders[0]
    return [
      ...(decoder === undefined ? [] : [{ _tag: "Mismatch" as const, ...decoder.at, detail: `${file.model} only works with ${partners.decoder}, not with ${decoder.model}.` }]),
      ...(encoder === undefined ? [] : [{ _tag: "Mismatch" as const, node: encoder.at.node, input: "type", detail: `${file.model} needs type on node ${encoder.at.node} to be ${partners.textEncoderType}.` }]),
    ]
  })
}

/** Everything that would stop ComfyUI from running the workflow, or the workflow as one that passed. */
export const checkWorkflow = (draft: WorkflowDraft, nodes: NodeDescriptions, known: KnownFiles): Either.Either<ValidWorkflow, Arr.NonEmptyReadonlyArray<WorkflowProblem>> => {
  const problems: WorkflowProblem[] = []
  const graph = fillGraph(draft, known, { seed: 0, images: {} })
  const fileInputs = new Set(draft.files.map(file => at(file.at)))
  // Known to be faulty or still open, so the input itself isn't reported as well.
  const settled = new Set<string>()

  for (const file of draft.files) {
    const spec = graph[file.at.node] && nodes[graph[file.at.node]!.class_type]
    // A loader ComfyUI lacks is reported as an unknown node.
    if (spec === undefined && Object.hasOwn(graph, file.at.node) && Option.isSome(fileValue(file, known))) continue
    if (Option.isNone(fileValue(file, known)) || spec === undefined || !inputSpecs(spec, {}).has(file.at.input)) {
      problems.push({ _tag: "UnknownFile", ...file.at, filename: file._tag === "Listed" ? `${file.model} (${file.size})` : file.filename })
      settled.add(at(file.at))
    }
  }

  problems.push(...mismatches(draft, graph, known))

  const owner = new Map<string, string>([...fileInputs].map(input => [input, "a model file"]))
  for (const setting of draft.settings) {
    const broken = (detail: string) => { problems.push({ _tag: "BrokenSetting", setting: setting.id, detail }) }
    const refs = settingInputs(setting)
    if (refs.length === 0) broken("It isn’t connected to anything.")
    if (setting._tag === "Number" && !(setting.value >= setting.min && setting.value <= setting.max)) {
      broken(`Its value must be from ${setting.min} to ${setting.max}.`)
      refs.forEach(ref => settled.add(at(ref)))
    }
    if (setting._tag === "Choice" && !setting.options.includes(setting.value)) broken(`Its value must be one of: ${setting.options.join(", ")}.`)
    for (const ref of refs) {
      const node = graph[ref.node]
      const description = node && nodes[node.class_type]
      if (node === undefined) broken(`Node ${ref.node} doesn’t exist.`)
      else if (description !== undefined && !inputSpecs(description, node.inputs).has(ref.input)) broken(`Node ${ref.node} has no input named ${ref.input}.`)
      const other = owner.get(at(ref))
      if (other !== undefined) broken(`${ref.input} on node ${ref.node} is already set by ${other}.`)
      owner.set(at(ref), `the setting ${setting.id}`)
      if (setting._tag === "Image" && setting.value === null) settled.add(at(ref))
    }
  }
  if (new Set(draft.settings.map(({ id }) => id)).size !== draft.settings.length) problems.push({ _tag: "BrokenSetting", setting: "", detail: "Two settings have the same ID." })
  // A picture that was chosen gets its name only when a run uploads it.
  for (const setting of draft.settings) if (setting._tag === "Image") for (const ref of setting.inputs) settled.add(at(ref))

  for (const [node, { class_type, inputs }] of Object.entries(graph)) {
    const description = Object.hasOwn(nodes, class_type) ? nodes[class_type] : undefined
    if (description === undefined) { problems.push({ _tag: "UnknownNode", node, classType: class_type }); continue }
    if (description.api_node) { problems.push({ _tag: "PaidNode", node, classType: class_type }); continue }
    for (const [input, spec] of inputSpecs(description, inputs)) {
      const ref = { node, input }
      if (settled.has(at(ref))) continue
      const value = inputs[input]
      const badConnection = (detail: string) => problems.push({ _tag: "BadConnection", ...ref, detail })
      if (value === undefined || value === null) {
        if (spec.required) problems.push({ _tag: "MissingInput", ...ref })
      } else if (isLink(value)) {
        const source = Object.hasOwn(graph, value[0]) ? graph[value[0]] : undefined
        if (source === undefined) { badConnection(`Node ${value[0]} doesn’t exist.`); continue }
        const outputs = nodes[source.class_type]?.output
        // An unknown source is already reported as an unknown node.
        if (outputs === undefined) continue
        if (value[1] >= outputs.length) badConnection(`Node ${value[0]} has no output ${value[1]}.`)
        else if (!accepts(spec.type, outputs[value[1]])) badConnection(`It needs ${typeNames(spec.type).join(" or ")}, and node ${value[0]} gives ${typeNames(outputs[value[1]]).join(" or ")}.`)
      } else if (!takesLiteral(spec.type)) {
        badConnection(`It needs a connection that gives ${typeNames(spec.type).join(" or ")}.`)
      } else if (fileInputs.has(at(ref))) {
        // The list ComfyUI gave when it started may lack a file downloaded since; readiness covers that.
      } else if (typeof value === "string" && typeNames(spec.type).includes("COMBO") && MODEL_FILE.test(value)) {
        problems.push({ _tag: "UnknownFile", ...ref, filename: value })
      } else Option.map(valueFault(spec, value), expected => problems.push({ _tag: "BadValue", ...ref, expected }))
    }
  }

  Option.map(findLoop(graph), node => problems.push({ _tag: "Loop", node }))
  const output = graph[draft.output] && nodes[graph[draft.output]!.class_type]
  if (output === undefined ? !Object.hasOwn(graph, draft.output) : !output.output_node) problems.push({ _tag: "NoImageOutput" })

  return Arr.isNonEmptyReadonlyArray(problems) ? Either.left(problems) : Either.right(ValidWorkflow(draft))
}
