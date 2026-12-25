import { isDeepStrictEqual } from "node:util"
import { PixelSize, type WorkflowDraft, type WorkflowEdit, type WorkflowId, WorkflowSetting, WorkflowStepId } from "@magnitudedev/acn-protocol"
import { defineHarnessTool, defineToolkit } from "@magnitudedev/harness"
import type { JsonObjectEncodedSchema } from "@magnitudedev/utils/schema"
import { Array as Arr, Effect, Either, Option, Ref, Schema } from "effect"
import { fillGraph, inputSpecs, isLink, type KnownFiles } from "../check"
import type { NodeDescriptions } from "../comfy-client"
import { describeEdits } from "../edit"
import type { WorkflowStore } from "../workflow-store"

/** Changes tried for one request before giving up. */
export const MAX_TRIES = 3
const MAX_MATCHES = 25

/** How the changes for one request are going. */
export interface Progress {
  readonly changes: ReadonlyArray<string>
  /** Refused changes since the last one that was made, by why. */
  readonly refusals: ReadonlyArray<string>
}
export const refuse = (reason: string) => (progress: Progress): Progress => ({ ...progress, refusals: [...progress.refusals, reason] })

const Text = (description: string) => Schema.String.annotations({ description })
const Value = Schema.Union(Schema.String, Schema.Number, Schema.Boolean)
/** Named fields, as the engine takes no tool with a tuple in it. */
const Link = Schema.Struct({ node: Text("Another node's ID"), output: Schema.Number.annotations({ description: "The position of its output, counted from 0" }) })
const NodeEdit = Schema.Union(
  Schema.Struct({ do: Schema.Literal("add"), node: Text("A new ID"), type: Text("The kind of node"), inputs: Schema.Record({ key: Schema.String, value: Schema.Union(Value, Link) }) }),
  Schema.Struct({ do: Schema.Literal("remove"), node: Schema.String }),
  Schema.Struct({ do: Schema.Literal("set"), node: Schema.String, input: Schema.String, value: Value }),
  Schema.Struct({ do: Schema.Literal("connect"), from: Schema.String, output: Schema.Number, to: Schema.String, input: Schema.String }),
)
const toEdit = (edit: typeof NodeEdit.Type): WorkflowEdit => {
  switch (edit.do) {
    case "add": return { _tag: "AddNode", node: edit.node, classType: edit.type, inputs: Object.fromEntries(Object.entries(edit.inputs).map(([input, value]) => [input, typeof value === "object" ? [value.node, value.output] : value])) }
    case "remove": return { _tag: "RemoveNode", node: edit.node }
    case "set": return { _tag: "SetInput", node: edit.node, input: edit.input, value: edit.value }
    case "connect": return { _tag: "Connect", from: edit.from, output: edit.output, to: edit.to, input: edit.input }
  }
}

const NewSetting = Schema.Struct({ id: Text("A new ID"), label: Text("What the page calls it"), node: Schema.String, input: Schema.String })
/** A setting for one input, of the kind and with the limits its node gives, holding the input's value. */
const settingFor = (draft: WorkflowDraft, nodes: NodeDescriptions, known: KnownFiles, { id, label, node, input }: typeof NewSetting.Type): Either.Either<WorkflowSetting, string> => {
  const filled = fillGraph(draft, known, { seed: 0, images: {} })[node]
  const description = filled && nodes[filled.class_type]
  const spec = description && inputSpecs(description, filled.inputs).get(input)
  if (filled === undefined || spec === undefined) return Either.left(`Node ${node} has no input named ${input}.`)
  const value = filled.inputs[input]
  if (isLink(value)) return Either.left(`${input} on node ${node} comes from another node, so it can’t be a setting.`)
  const base = { id, label, inputs: [{ node, input }], value }
  const { min = 0, max = 1_000_000, step = spec.type === "INT" ? 1 : 0.1, options } = spec.limits
  const candidate = spec.type === "STRING" ? { _tag: "Text", ...base }
    : spec.type === "BOOLEAN" ? { _tag: "Toggle", ...base }
    : spec.type === "COMBO" ? { _tag: "Choice", ...base, options }
    : spec.type === "INT" && (input === "seed" || input === "noise_seed") ? { _tag: "Seed", ...base }
    : { _tag: "Number", ...base, min, max, step }
  return Either.fromOption(Schema.decodeUnknownOption(WorkflowSetting)(candidate), () => `${input} on node ${node} can’t be a setting.`)
}

/** What a kind of node takes and gives, or the kinds whose names match. */
const lookUp = (nodes: NodeDescriptions, search: string): string => {
  const exact = Object.hasOwn(nodes, search) ? nodes[search] : undefined
  if (exact !== undefined && !exact.api_node) return JSON.stringify({
    type: search, description: exact.description,
    inputs: Object.fromEntries([...inputSpecs(exact, {})].map(([input, { type, limits: { tooltip, options, ...limits }, required }]) =>
      [input, { type, required, ...limits, ...(Array.isArray(options) ? { options: options.slice(0, MAX_MATCHES) } : {}) }])),
    outputs: exact.output,
  })
  const words = search.toLowerCase().split(/\s+/)
  const found = Object.entries(nodes).filter(([type, { api_node, display_name }]) => !api_node && words.every(word => `${type} ${display_name}`.toLowerCase().includes(word)))
  if (found.length === 0) return "No kind of node matches. Try one shorter word."
  return JSON.stringify({ matches: found.slice(0, MAX_MATCHES).map(([type]) => type), ...(found.length > MAX_MATCHES ? { more: found.length - MAX_MATCHES } : {}) })
}

/**
 * All the assistant can do. Each change goes through the same check as the user's own, and none can start a run or a download.
 * A refusal is an answer the model reads, not a failure, which would end its turn.
 */
export const makeAssistantToolkit = (options: {
  readonly id: WorkflowId
  readonly workflows: WorkflowStore
  readonly nodes: Effect.Effect<NodeDescriptions>
  readonly files: KnownFiles
  readonly missing: (draft: WorkflowDraft) => Effect.Effect<ReadonlyArray<string>>
  readonly progress: Ref.Ref<Progress>
}) => {
  const change = (plan: (draft: WorkflowDraft, nodes: NodeDescriptions) => Either.Either<ReadonlyArray<WorkflowEdit>, string>): Effect.Effect<string> => Effect.gen(function* () {
    if ((yield* Ref.get(options.progress)).refusals.length >= MAX_TRIES) return "Not tried: too many changes were refused. Tell the user."
    const { draft } = yield* options.workflows.get(options.id)
    const edits = yield* plan(draft, yield* options.nodes)
    if (!Arr.isNonEmptyReadonlyArray(edits)) return "Nothing to change."
    const { draft: after } = yield* options.workflows.edit(options.id, edits, { author: "Assistant", summary: describeEdits(draft, edits) })
    if (isDeepStrictEqual(after, draft)) return "The workflow already is like that. Nothing changed."
    const made = edits.map(edit => describeEdits(draft, [edit]))
    yield* Ref.update(options.progress, ({ changes }) => ({ changes: [...changes, ...new Set(made)], refusals: [] }))
    const missing = yield* options.missing(after)
    return missing.length === 0 ? "Changed and saved." : `Changed and saved. The user must download ${missing.join(" and ")} in the list on the page before Generate works.`
  }).pipe(Effect.catchAll((error) => {
    const reason = typeof error === "string" ? error
      : error._tag === "WorkflowEditRefused" ? error.reasons.join(" ")
      : error._tag === "WorkflowNotFound" ? "The workflow no longer exists."
      : error.message
    return Effect.as(Ref.update(options.progress, refuse(reason)), `Refused, and nothing was changed. ${reason}`)
  }))
  const tool = <const S extends Schema.Schema.AnyNoContext>(name: string, description: string, inputSchema: JsonObjectEncodedSchema<S>, execute: (input: Schema.Schema.Type<S>) => Effect.Effect<string>) =>
    ({ tool: defineHarnessTool({ definition: { name, description, inputSchema, outputSchema: Schema.String }, execute }) })

  return defineToolkit({
    change_settings: tool("change_settings", "Change the values of settings on the page, such as the prompt or size.",
      Schema.Struct({ changes: Schema.Array(Schema.Struct({ setting: Text("The setting's ID"), value: Schema.Union(Value, PixelSize, Schema.Null).annotations({ description: "A Size takes width and height. A Seed takes null for a random one." }) })) }),
      ({ changes }) => change(() => Either.right(changes.map(({ setting, value }) => ({ _tag: "SetSetting", setting, value }))))),
    change_model: tool("change_model", "Use other models, or other sizes of the same models, for the workflow's model files. Change models that belong together in one call.",
      Schema.Struct({ changes: Schema.Array(Schema.Struct({ file: Text("The model file's ID in the workflow"), model: Text("The ID of a model you can use"), size: Text("One of that model's sizes") })) }),
      ({ changes }) => change(() => Either.right(changes.map(edit => ({ _tag: "SetModel", ...edit }))))),
    add_step: tool("add_step", "Add a tested step just before the image is saved.", Schema.Struct({ step: WorkflowStepId }), ({ step }) => change(() => Either.right([{ _tag: "AddStep", step }]))),
    remove_step: tool("remove_step", "Take out a step that add_step added.", Schema.Struct({ step: WorkflowStepId }), ({ step }) => change(() => Either.right([{ _tag: "RemoveStep", step }]))),
    edit_setting_list: tool("edit_setting_list", "Show inputs of nodes as settings on the page, or take settings off it. Their values stay the same.",
      Schema.Struct({ add: Schema.Array(NewSetting), remove: Schema.Array(Text("A setting's ID")) }),
      ({ add, remove }) => change((draft, nodes) => Either.map(Either.all(add.map(wanted => settingFor(draft, nodes, options.files, wanted))), settings => [
        ...settings.map((setting): WorkflowEdit => ({ _tag: "AddSetting", setting })),
        ...remove.map((setting): WorkflowEdit => ({ _tag: "RemoveSetting", setting })),
      ]))),
    look_up_node: tool("look_up_node", "See what a kind of node takes and gives, by its exact name, or find kinds of node by a word in their names.",
      Schema.Struct({ search: Schema.String }), ({ search }) => Effect.map(options.nodes, nodes => lookUp(nodes, search.trim()))),
    edit_nodes: tool("edit_nodes", "Add, remove, set or connect nodes. All the edits are made together or not at all, so the workflow must work after the last one.",
      Schema.Struct({ edits: Schema.Array(NodeEdit) }), ({ edits }) => change(() => Either.right(edits.map(toEdit)))),
  })
}
