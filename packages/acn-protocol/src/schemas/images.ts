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
