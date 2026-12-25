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
