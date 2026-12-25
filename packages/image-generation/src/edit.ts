import { type ApiGraph, GraphLink, type GraphNode, type InputRef, PictureId, PixelSize, type WorkflowDraft, type WorkflowEdit, type WorkflowFile, type WorkflowSetting } from "@magnitudedev/acn-protocol"
import { Either, Option, Schema } from "effect"
import { fillGraph, inputSpecs, type KnownFiles, settingInputs } from "./check"
import type { NodeDescriptions } from "./comfy-client"
import { stepPrefix, workflowSteps } from "./steps"

type Edited = Either.Either<WorkflowDraft, string>
type Of<Tag extends WorkflowEdit["_tag"]> = Extract<WorkflowEdit, { readonly _tag: Tag }>

const same = (a: InputRef, b: InputRef) => a.node === b.node && a.input === b.input
const isLink = Schema.is(GraphLink)

const withInputs = (graph: ApiGraph, node: string, change: (inputs: GraphNode["inputs"]) => GraphNode["inputs"]): ApiGraph => {
  const current = graph[node]
  return current === undefined ? graph : { ...graph, [node]: { ...current, inputs: change(current.inputs) } }
}
const omit = <T>(record: Readonly<Record<string, T>>, keys: ReadonlyArray<string>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)))

const settingWith = (setting: WorkflowSetting, value: unknown): Option.Option<WorkflowSetting> => {
  const as = <A, I>(schema: Schema.Schema<A, I>, put: (value: A) => WorkflowSetting) => Option.map(Schema.decodeUnknownOption(schema)(value), put)
  switch (setting._tag) {
    case "Text": case "Choice": return as(Schema.String, value => ({ ...setting, value }))
    case "Number": return as(Schema.Number.pipe(Schema.finite()), value => ({ ...setting, value }))
    case "Toggle": return as(Schema.Boolean, value => ({ ...setting, value }))
    case "Size": return as(PixelSize, value => ({ ...setting, value }))
    case "Seed": return as(Schema.NullOr(Schema.Number.pipe(Schema.int(), Schema.nonNegative())), value => ({ ...setting, value }))
    case "Image": return as(Schema.NullOr(PictureId), value => ({ ...setting, value }))
  }
}

/** What already sets an input, if a setting or model file does. */
const boundBy = (draft: WorkflowDraft, ref: InputRef): Option.Option<string> => {
  const setting = draft.settings.find(setting => settingInputs(setting).some(other => same(other, ref)))
  if (setting !== undefined) return Option.some(`the setting “${setting.label}” (${setting.id})`)
  const file = draft.files.find(({ at }) => same(at, ref))
  return file === undefined ? Option.none() : Option.some(`the model file ${file.id}`)
}

const applyEdit = (draft: WorkflowDraft, edit: WorkflowEdit, nodes: NodeDescriptions, known: KnownFiles): Edited => {
  const refuse = (reason: string): Edited => Either.left(reason)
  const noNode = (node: string) => refuse(`There is no node ${node}.`)

  /** Sets one input that nothing else sets and the node really has. */
  const setInput = (node: string, input: string, value: unknown): Edited => {
    const current = draft.graph[node]
    if (current === undefined) return noNode(node)
    const owner = boundBy(draft, { node, input })
    if (Option.isSome(owner)) return refuse(`${input} on node ${node} is set by ${owner.value}. Change that instead.`)
    // The filled graph has the loader a chosen size uses.
    const filled = fillGraph(draft, known, { seed: 0, images: {} })[node]!
    const description = nodes[filled.class_type]
    if (description !== undefined && !inputSpecs(description, { ...filled.inputs, [input]: value }).has(input)) return refuse(`${filled.class_type} has no input named ${input}.`)
    return Either.right({ ...draft, graph: withInputs(draft.graph, node, inputs => ({ ...inputs, [input]: value })) })
  }
  const setFile = (id: string, change: (file: WorkflowFile) => WorkflowFile): Edited =>
    draft.files.some(file => file.id === id)
      ? Either.right({ ...draft, files: draft.files.map(file => file.id === id ? change(file) : file) })
      : refuse(`There is no model file ${id}.`)
  /** The input of the output node that takes its pictures. */
  const outputInput = Option.fromNullable(Object.entries(draft.graph[draft.output]?.inputs ?? {}).find((entry): entry is [string, GraphLink] => isLink(entry[1])))

  const handlers: { readonly [Tag in WorkflowEdit["_tag"]]: (edit: Of<Tag>) => Edited } = {
    SetSetting: ({ setting: id, value }) => {
      const setting = draft.settings.find(setting => setting.id === id)
      if (setting === undefined) return refuse(`There is no setting ${id}.`)
      return Option.match(settingWith(setting, value), {
        onNone: () => refuse(`That value doesn’t fit the setting “${setting.label}”.`),
        onSome: changed => Either.right({ ...draft, settings: draft.settings.map(other => other === setting ? changed : other) }),
      })
    },
    SetSize: ({ file: id, size }) => {
      const file = draft.files.find(file => file.id === id)
      return file?._tag === "LocalOnly" ? refuse("A file of your own has only one size.") : setFile(id, file => file._tag === "Listed" ? { ...file, size } : file)
    },
    SetModel: ({ file, model, size }) => setFile(file, ({ id, at }) => ({ _tag: "Listed", id, at, model, size })),
    AddStep: ({ step }) => {
      const { label, build } = workflowSteps[step]
      if (Object.keys(draft.graph).some(node => node.startsWith(stepPrefix(step)))) return refuse(`The workflow already has the step “${label}”.`)
      if (Option.isNone(outputInput)) return refuse("The workflow’s output takes no pictures.")
      const [input, source] = outputInput.value
      const parts = build(source)
      return Either.right({
        ...draft,
        graph: withInputs({ ...draft.graph, ...parts.nodes }, draft.output, inputs => ({ ...inputs, [input]: parts.result })),
        files: [...draft.files, ...parts.files],
      })
    },
    RemoveStep: ({ step }) => {
      const { label, build } = workflowSteps[step]
      const added = Object.keys(draft.graph).filter(node => node.startsWith(stepPrefix(step)))
      if (added.length === 0) return refuse(`The workflow doesn’t have the step “${label}”.`)
      const { result } = build(["", 0])
      // The step's pictures come from the one node outside it.
      const source = added.flatMap(node => Object.values(draft.graph[node]!.inputs)).find((value): value is GraphLink => isLink(value) && !added.includes(value[0]))
      if (source === undefined) return refuse(`The step “${label}” has been changed too much to take out.`)
      const graph = Object.fromEntries(Object.entries(omit(draft.graph, added)).map(([id, node]) => [id, {
        ...node, inputs: Object.fromEntries(Object.entries(node.inputs).map(([input, value]) => [input, isLink(value) && value[0] === result[0] ? source : value])),
      }]))
      return Either.right(withoutNodes({ ...draft, graph }, added))
    },
    AddNode: ({ node, classType, inputs }) => {
      if (Object.hasOwn(draft.graph, node)) return refuse(`There already is a node ${node}.`)
      const description = nodes[classType]
      if (description === undefined) return refuse(`ComfyUI has no node named ${classType}.`)
      const specs = inputSpecs(description, inputs)
      const extra = Object.keys(inputs).filter(input => !specs.has(input))
      return extra.length > 0
        ? refuse(`${classType} has no input named ${extra.join(" or ")}.`)
        : Either.right({ ...draft, graph: { ...draft.graph, [node]: { class_type: classType, inputs } } })
    },
    RemoveNode: ({ node }) => Object.hasOwn(draft.graph, node) ? Either.right(withoutNodes({ ...draft, graph: omit(draft.graph, [node]) }, [node])) : noNode(node),
    SetInput: ({ node, input, value }) => setInput(node, input, value),
    Connect: ({ from, output, to, input }) => setInput(to, input, [from, output]),
    AddSetting: ({ setting }) => {
      if (draft.settings.some(({ id }) => id === setting.id)) return refuse(`There already is a setting ${setting.id}.`)
      const graph = settingInputs(setting).reduce((graph, { node, input }) => withInputs(graph, node, inputs => omit(inputs, [input])), draft.graph)
      return Either.right({ ...draft, graph, settings: [...draft.settings, setting] })
    },
    RemoveSetting: ({ setting: id }) => {
      const setting = draft.settings.find(setting => setting.id === id)
      if (setting === undefined) return refuse(`There is no setting ${id}.`)
      if (setting._tag === "Image") return refuse("The workflow needs its picture setting.")
      // The nodes keep the setting's last value.
      const filled = fillGraph({ ...draft, settings: [setting], files: [] }, known, { seed: 0, images: {} })
      return Either.right({ ...draft, graph: filled, settings: draft.settings.filter(other => other !== setting) })
    },
  }
  return (handlers[edit._tag] as (edit: WorkflowEdit) => Edited)(edit)
}

/** Drops what pointed at nodes that are gone; a setting left with nothing to set goes too. */
const withoutNodes = (draft: WorkflowDraft, gone: ReadonlyArray<string>): WorkflowDraft => {
  const kept = (refs: ReadonlyArray<InputRef>) => refs.filter(({ node }) => !gone.includes(node))
  return {
    ...draft,
    files: draft.files.filter(({ at }) => !gone.includes(at.node)),
    settings: draft.settings
      .map((setting): WorkflowSetting => setting._tag === "Size" ? { ...setting, width: kept(setting.width), height: kept(setting.height) } : { ...setting, inputs: kept(setting.inputs) })
      .filter(setting => settingInputs(setting).length > 0),
  }
}

/** What a set of edits did, in a few words, for Undo. */
export const describeEdits = (draft: WorkflowDraft, edits: ReadonlyArray<WorkflowEdit>): string => {
  const [first] = edits
  if (first === undefined || edits.length > 1) return "Changed the workflow"
  switch (first._tag) {
    case "SetSetting": return `Changed ${(draft.settings.find(({ id }) => id === first.setting)?.label ?? first.setting).toLowerCase()}`
    case "SetSize": case "SetModel": return "Changed a model"
    case "AddStep": return `Added ${workflowSteps[first.step].label.toLowerCase()}`
    case "RemoveStep": return `Removed ${workflowSteps[first.step].label.toLowerCase()}`
    case "AddSetting": return `Added the setting ${first.setting.label}`
    case "RemoveSetting": return `Removed the setting ${draft.settings.find(({ id }) => id === first.setting)?.label ?? first.setting}`
    default: return "Changed the workflow"
  }
}

/** The workflow with every edit made in order, or why one can't be. The result still has to pass `checkWorkflow`. */
export const applyEdits = (draft: WorkflowDraft, edits: ReadonlyArray<WorkflowEdit>, nodes: NodeDescriptions, known: KnownFiles): Edited =>
  edits.reduce<Edited>((current, edit) => Either.flatMap(current, draft => applyEdit(draft, edit, nodes, known)), Either.right(draft))
