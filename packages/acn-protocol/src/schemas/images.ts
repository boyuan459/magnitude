import { Schema } from "effect"

/** A node's key in a ComfyUI graph. */
export const GraphNodeId = Schema.String.pipe(Schema.minLength(1))
export type GraphNodeId = typeof GraphNodeId.Type

/** An input fed by another node: that node's key and the position of its output. */
export const GraphLink = Schema.Tuple(GraphNodeId, Schema.Number.pipe(Schema.int(), Schema.nonNegative()))
export type GraphLink = typeof GraphLink.Type

export const GraphNode = Schema.Struct({
  class_type: Schema.String,
  inputs: Schema.Record({ key: Schema.String, value: Schema.Unknown }),
})
export type GraphNode = typeof GraphNode.Type

/** A graph in ComfyUI's API format, the only one its `/prompt` endpoint runs. */
export const ApiGraph = Schema.Record({ key: GraphNodeId, value: GraphNode })
export type ApiGraph = typeof ApiGraph.Type

export class ComfyUnreachable extends Schema.TaggedError<ComfyUnreachable>()("ComfyUnreachable", { address: Schema.String }) {}
/** Something answered at the address, but not as ComfyUI does. */
export class NotComfyUI extends Schema.TaggedError<NotComfyUI>()("NotComfyUI", { address: Schema.String }) {}
export class ComfyTimedOut extends Schema.TaggedError<ComfyTimedOut>()("ComfyTimedOut", { address: Schema.String }) {}
/** ComfyUI refused a graph. `nodeErrors` are its own messages, by node. */
export class ComfyRejected extends Schema.TaggedError<ComfyRejected>()("ComfyRejected", {
  message: Schema.String,
  nodeErrors: Schema.Record({ key: Schema.String, value: Schema.Array(Schema.String) }),
}) {}
export const ComfyError = Schema.Union(ComfyUnreachable, NotComfyUI, ComfyTimedOut, ComfyRejected)
export type ComfyError = typeof ComfyError.Type

export const DEFAULT_COMFY_ADDRESS = "http://127.0.0.1:8188"

export class InvalidComfyAddress extends Schema.TaggedError<InvalidComfyAddress>()("InvalidComfyAddress", { address: Schema.String }) {}

/** Why Magnitude isn't connected: nobody has connected yet, or what the last attempt found. */
export const ComfyDisconnection = Schema.Literal("NeverConnected", "ComfyUnreachable", "NotComfyUI", "ComfyTimedOut")
export type ComfyDisconnection = typeof ComfyDisconnection.Type

export const ComfyGpu = Schema.Struct({ name: Schema.String, vramBytes: Schema.Number })
export type ComfyGpu = typeof ComfyGpu.Type

/** Where downloads go: suggested from what ComfyUI reports until the user confirms or changes it. */
export const ComfyModelsFolder = Schema.Struct({ path: Schema.String, confirmed: Schema.Boolean })
export type ComfyModelsFolder = typeof ComfyModelsFolder.Type

export const ComfyConnectionState = Schema.Union(
  Schema.TaggedStruct("NotConnected", { address: Schema.String, reason: ComfyDisconnection }),
  Schema.TaggedStruct("Connected", {
    address: Schema.String,
    version: Schema.String,
    gpu: Schema.OptionFromNullOr(ComfyGpu),
    /** Whether ComfyUI runs on the computer running Magnitude, where Magnitude can reach its folders. */
    isLocal: Schema.Boolean,
    /** Whether the ComfyUI-GGUF add-on, which loads Q sizes, is installed. */
    hasGguf: Schema.Boolean,
    modelsFolder: Schema.OptionFromNullOr(ComfyModelsFolder),
  }),
)
export type ComfyConnectionState = typeof ComfyConnectionState.Type

export class ComfyFolderUnusable extends Schema.TaggedError<ComfyFolderUnusable>()("ComfyFolderUnusable", {
  path: Schema.String,
  reason: Schema.Literal("NotFound", "NotWritable"),
}) {}
/** Magnitude couldn't read or write its own saved image data. */
export class ImageStorageFailed extends Schema.TaggedError<ImageStorageFailed>()("ImageStorageFailed", { message: Schema.String }) {}

/** One input of one node. */
export const InputRef = Schema.Struct({ node: GraphNodeId, input: Schema.String })
export type InputRef = typeof InputRef.Type

export const PixelSize = Schema.Struct({ width: Schema.Number.pipe(Schema.int(), Schema.positive()), height: Schema.Number.pipe(Schema.int(), Schema.positive()) })
export type PixelSize = typeof PixelSize.Type

const settingBase = { id: Schema.String.pipe(Schema.minLength(1)), label: Schema.String.pipe(Schema.minLength(1)) }

/**
 * A control on the page and the node inputs it sets. The setting holds the value; the graph doesn't repeat it.
 */
export const WorkflowSetting = Schema.Union(
  Schema.TaggedStruct("Text", { ...settingBase, inputs: Schema.Array(InputRef), value: Schema.String }),
  Schema.TaggedStruct("Number", {
    ...settingBase, inputs: Schema.Array(InputRef),
    min: Schema.Number, max: Schema.Number, step: Schema.Number.pipe(Schema.positive()), value: Schema.Number,
  }),
  Schema.TaggedStruct("Choice", { ...settingBase, inputs: Schema.Array(InputRef), options: Schema.Array(Schema.String), value: Schema.String }),
  Schema.TaggedStruct("Toggle", { ...settingBase, inputs: Schema.Array(InputRef), value: Schema.Boolean }),
  Schema.TaggedStruct("Size", { ...settingBase, width: Schema.Array(InputRef), height: Schema.Array(InputRef), value: PixelSize }),
  /** Null picks a random seed for each run. */
  Schema.TaggedStruct("Seed", { ...settingBase, inputs: Schema.Array(InputRef), value: Schema.NullOr(Schema.Number.pipe(Schema.int(), Schema.nonNegative())) }),
  /** An input picture's ID; null until one is chosen. */
  Schema.TaggedStruct("Image", { ...settingBase, inputs: Schema.Array(InputRef), value: Schema.NullOr(Schema.String) }),
)
export type WorkflowSetting = typeof WorkflowSetting.Type

/** A model file a node loads. It names the file; the graph doesn't repeat it. */
export const WorkflowFile = Schema.Union(
  /** A model Magnitude offers, in one of its sizes. */
  Schema.TaggedStruct("Listed", { id: Schema.String, at: InputRef, model: Schema.String, size: Schema.String }),
  /** A file from an imported workflow that Magnitude doesn't offer, used if ComfyUI has it. */
  Schema.TaggedStruct("LocalOnly", { id: Schema.String, at: InputRef, filename: Schema.String }),
)
export type WorkflowFile = typeof WorkflowFile.Type

export const WorkflowDraft = Schema.Struct({
  graph: ApiGraph,
  settings: Schema.Array(WorkflowSetting),
  files: Schema.Array(WorkflowFile),
  /** The node whose images the page shows. */
  output: GraphNodeId,
})
export type WorkflowDraft = typeof WorkflowDraft.Type

/** Why ComfyUI couldn't run a workflow. */
export const WorkflowProblem = Schema.Union(
  Schema.TaggedStruct("UnknownNode", { node: GraphNodeId, classType: Schema.String }),
  Schema.TaggedStruct("PaidNode", { node: GraphNodeId, classType: Schema.String }),
  Schema.TaggedStruct("MissingInput", { node: GraphNodeId, input: Schema.String }),
  Schema.TaggedStruct("BadValue", { node: GraphNodeId, input: Schema.String, expected: Schema.String }),
  Schema.TaggedStruct("BadConnection", { node: GraphNodeId, input: Schema.String, detail: Schema.String }),
  Schema.TaggedStruct("Loop", { node: GraphNodeId }),
  Schema.TaggedStruct("NoImageOutput", {}),
  Schema.TaggedStruct("BrokenSetting", { setting: Schema.String, detail: Schema.String }),
  Schema.TaggedStruct("UnknownFile", { node: GraphNodeId, input: Schema.String, filename: Schema.String }),
)
export type WorkflowProblem = typeof WorkflowProblem.Type
