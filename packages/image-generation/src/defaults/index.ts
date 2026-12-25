import { WorkflowDraft, WorkflowId } from "@magnitudedev/acn-protocol"
import { Schema } from "effect"
import { NodeDescriptions } from "../comfy-client"
import type { DefaultWorkflow } from "../workflow-store"
import nodes from "./nodes.json"
import textToImage from "./text-to-image.json"

const draft = Schema.decodeUnknownSync(WorkflowDraft)

export const defaultWorkflows: ReadonlyArray<DefaultWorkflow> = [
  { id: WorkflowId.make("text-to-image"), name: "Text to image", draft: draft(textToImage) },
]

/** The nodes the shipped workflows use, as ComfyUI 0.49.3 describes them: enough to edit settings before connecting. */
export const shippedNodes: NodeDescriptions = Schema.decodeUnknownSync(NodeDescriptions)(nodes)
