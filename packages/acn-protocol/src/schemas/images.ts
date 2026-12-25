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

/** Names a picture the user chose for a workflow to start from, by its content and kind. */
export const PictureId = Schema.String.pipe(Schema.pattern(/^[0-9a-f]{64}\.(png|jpg|webp)$/), Schema.brand("PictureId"))
export type PictureId = typeof PictureId.Type
export class PictureRefused extends Schema.TaggedError<PictureRefused>()("PictureRefused", { reason: Schema.Literal("NotAPicture", "TooLarge") }) {}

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
  /** The picture the workflow starts from; null until one is chosen. */
  Schema.TaggedStruct("Image", { ...settingBase, inputs: Schema.Array(InputRef), value: Schema.NullOr(PictureId) }),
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
  /** Its models weren't made to work together. */
  Schema.TaggedStruct("Mismatch", { node: GraphNodeId, input: Schema.String, detail: Schema.String }),
  Schema.TaggedStruct("Loop", { node: GraphNodeId }),
  Schema.TaggedStruct("NoImageOutput", {}),
  Schema.TaggedStruct("BrokenSetting", { setting: Schema.String, detail: Schema.String }),
  Schema.TaggedStruct("UnknownFile", { node: GraphNodeId, input: Schema.String, filename: Schema.String }),
)
export type WorkflowProblem = typeof WorkflowProblem.Type

/** Names a stored workflow, and the file that holds it. */
export const WorkflowId = Schema.String.pipe(Schema.pattern(/^[a-z0-9][a-z0-9-]{0,63}$/), Schema.brand("WorkflowId"))
export type WorkflowId = typeof WorkflowId.Type

/** A tested group of nodes that can be put just before a workflow's output. */
export const WorkflowStepId = Schema.Literal("sharpen", "upscale")
export type WorkflowStepId = typeof WorkflowStepId.Type

export const WorkflowEdit = Schema.Union(
  Schema.TaggedStruct("SetSetting", { setting: Schema.String, value: Schema.Unknown }),
  Schema.TaggedStruct("SetSize", { file: Schema.String, size: Schema.String }),
  Schema.TaggedStruct("SetModel", { file: Schema.String, model: Schema.String, size: Schema.String }),
  Schema.TaggedStruct("AddStep", { step: WorkflowStepId }),
  Schema.TaggedStruct("RemoveStep", { step: WorkflowStepId }),
  Schema.TaggedStruct("AddNode", { node: GraphNodeId, classType: Schema.String, inputs: Schema.Record({ key: Schema.String, value: Schema.Unknown }) }),
  Schema.TaggedStruct("RemoveNode", { node: GraphNodeId }),
  Schema.TaggedStruct("SetInput", { node: GraphNodeId, input: Schema.String, value: Schema.Unknown }),
  Schema.TaggedStruct("Connect", { from: GraphNodeId, output: Schema.Number, to: GraphNodeId, input: Schema.String }),
  Schema.TaggedStruct("AddSetting", { setting: WorkflowSetting }),
  Schema.TaggedStruct("RemoveSetting", { setting: Schema.String }),
)
export type WorkflowEdit = typeof WorkflowEdit.Type

export const WorkflowAuthor = Schema.Literal("User", "Assistant")
export type WorkflowAuthor = typeof WorkflowAuthor.Type

export const WorkflowSummary = Schema.Struct({
  id: WorkflowId,
  name: Schema.String,
  origin: Schema.Literal("Default", "Imported"),
  /** Whether it differs from the workflow it began as. */
  edited: Schema.Boolean,
})
export type WorkflowSummary = typeof WorkflowSummary.Type

export const WorkflowView = Schema.Struct({
  ...WorkflowSummary.fields,
  draft: WorkflowDraft,
  /** The change Undo would reverse. */
  lastChange: Schema.OptionFromNullOr(Schema.Struct({ author: WorkflowAuthor, summary: Schema.String })),
  /** Why the ComfyUI last connected can't run it; empty when it can. */
  problems: Schema.Array(Schema.String),
})
export type WorkflowView = typeof WorkflowView.Type

export class WorkflowNotFound extends Schema.TaggedError<WorkflowNotFound>()("WorkflowNotFound", { id: Schema.String }) {}
/** The change would have made the workflow one ComfyUI can't run, so nothing was saved. */
export class WorkflowEditRefused extends Schema.TaggedError<WorkflowEditRefused>()("WorkflowEditRefused", { reasons: Schema.Array(Schema.String) }) {}

/** Why a file couldn't be read as a workflow. */
export const WorkflowImportFault = Schema.Union(
  /** Without ComfyUI's node descriptions, nothing in the file can be checked. */
  Schema.TaggedStruct("NeverConnected", {}),
  /** ComfyUI's saved format, which holds the editor's layout and can't be run. */
  Schema.TaggedStruct("OrdinaryFormat", {}),
  Schema.TaggedStruct("NotAWorkflow", {}),
  Schema.TaggedStruct("NoImageOutput", {}),
  /** The name points outside ComfyUI's model folders. */
  Schema.TaggedStruct("UnsafeFileName", { filename: Schema.String }),
)
export type WorkflowImportFault = typeof WorkflowImportFault.Type
export class WorkflowImportRefused extends Schema.TaggedError<WorkflowImportRefused>()("WorkflowImportRefused", { reason: WorkflowImportFault }) {}

/** What the user calls an imported workflow. */
export const WorkflowName = Schema.Trim.pipe(Schema.minLength(1), Schema.maxLength(80))

/** Names a run, and the job in ComfyUI that does it. */
export const ImageRunId = Schema.UUID.pipe(Schema.brand("ImageRunId"))
export type ImageRunId = typeof ImageRunId.Type
/** Names a saved image, and the files that hold it. Newer images sort after older ones. */
export const ImageId = Schema.String.pipe(Schema.pattern(/^[a-z0-9]{1,32}-[a-z0-9]{1,32}$/), Schema.brand("ImageId"))
export type ImageId = typeof ImageId.Type

export const RunFailure = Schema.Union(
  Schema.TaggedStruct("OutOfMemory", {}),
  /** ComfyUI stopped answering. If it finished the image, Magnitude saves it once ComfyUI answers again. */
  Schema.TaggedStruct("StoppedResponding", {}),
  /** ComfyUI restarted and no longer knows the run. */
  Schema.TaggedStruct("Lost", {}),
  Schema.TaggedStruct("Rejected", { reasons: Schema.Array(Schema.String) }),
  Schema.TaggedStruct("Failed", { message: Schema.String }),
)
export type RunFailure = typeof RunFailure.Type

export const RunState = Schema.Union(
  /** Sent to ComfyUI, which may be busy with other work. */
  Schema.TaggedStruct("Waiting", {}),
  Schema.TaggedStruct("Running", { fraction: Schema.Number.pipe(Schema.between(0, 1)) }),
  Schema.TaggedStruct("Saving", {}),
  Schema.TaggedStruct("Finished", { images: Schema.Array(ImageId) }),
  Schema.TaggedStruct("Failed", { failure: RunFailure }),
  Schema.TaggedStruct("Cancelled", {}),
)
export type RunState = typeof RunState.Type
export const ImageRun = Schema.Struct({ id: ImageRunId, workflow: WorkflowId, state: RunState })
export type ImageRun = typeof ImageRun.Type
export const isRunActive = (run: ImageRun): boolean => run.state._tag === "Waiting" || run.state._tag === "Running" || run.state._tag === "Saving"

export class ImageRunRefused extends Schema.TaggedError<ImageRunRefused>()("ImageRunRefused", {
  reason: Schema.Union(
    Schema.TaggedStruct("NotConnected", {}),
    Schema.TaggedStruct("AlreadyRunning", {}),
    /** Model files or pictures the workflow still needs, by name. */
    Schema.TaggedStruct("NotReady", { missing: Schema.Array(Schema.String) }),
    Schema.TaggedStruct("Invalid", { reasons: Schema.Array(Schema.String) }),
    /** A chat model is loading or answering, and the user hasn't said what should happen to it. */
    Schema.TaggedStruct("ChatIsBusy", {}),
  ),
}) {}
/** What an image does while a chat model uses the graphics card. */
export const WhenChatting = Schema.Literal("Ask", "Wait", "Stop")
export type WhenChatting = typeof WhenChatting.Type

export const GeneratedImage = Schema.Struct({
  id: ImageId,
  run: ImageRunId,
  workflow: Schema.Struct({ id: WorkflowId, name: Schema.String }),
  /** The workflow as it ran, so its settings can be used again. */
  draft: WorkflowDraft,
  seed: Schema.Number,
  createdAt: Schema.Number,
})
export type GeneratedImage = typeof GeneratedImage.Type
export const ImagePage = Schema.Struct({ images: Schema.Array(GeneratedImage), total: Schema.Number })
export type ImagePage = typeof ImagePage.Type
export const ImageContent = Schema.Struct({ mediaType: Schema.String, bytes: Schema.Uint8ArrayFromBase64 })
export type ImageContent = typeof ImageContent.Type
export class ImageNotFound extends Schema.TaggedError<ImageNotFound>()("ImageNotFound", { id: Schema.String }) {}

/** Where a picture comes from: a file the user chose, or an image made earlier. */
export const PictureSource = Schema.Union(
  Schema.TaggedStruct("File", { bytes: Schema.Uint8ArrayFromBase64 }),
  Schema.TaggedStruct("Image", { id: ImageId }),
)
export type PictureSource = typeof PictureSource.Type

/** How a model size suits the graphics card ComfyUI uses. */
export const ModelFit = Schema.Literal("Fits", "Tight", "TooLarge")
export type ModelFit = typeof ModelFit.Type

/** One size of one listed model. */
export const ModelSizeRef = Schema.Struct({ model: Schema.String, size: Schema.String })
export type ModelSizeRef = typeof ModelSizeRef.Type

export const ImageModelSize = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  quality: Schema.String,
  bytes: Schema.Number,
  filename: Schema.String,
  /** Its page at the publisher. */
  page: Schema.String,
  /** None before the graphics card is known, or without one. */
  fit: Schema.OptionFromNullOr(ModelFit),
  /** Whether ComfyUI must first get an add-on to load it. */
  needsAddOn: Schema.Boolean,
})
export type ImageModelSize = typeof ImageModelSize.Type
export const ImageModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  tag: Schema.String,
  /** Year and month. */
  released: Schema.OptionFromNullOr(Schema.String),
  license: Schema.String,
  maker: Schema.String,
  publisher: Schema.String,
  description: Schema.String,
  sizes: Schema.NonEmptyArray(ImageModelSize),
})
export type ImageModel = typeof ImageModel.Type

export const DownloadFailure = Schema.Literal("Network", "Disk", "Corrupt")
export type DownloadFailure = typeof DownloadFailure.Type

export const ModelFileState = Schema.Union(
  /** ComfyUI isn't connected, so nobody knows what it has. */
  Schema.TaggedStruct("Unknown", {}),
  /** ComfyUI has it. `differentVersion` when its length isn't the listed file's. */
  Schema.TaggedStruct("Ready", { downloadedHere: Schema.Boolean, differentVersion: Schema.Boolean }),
  /** `keptBytes` are left from a stopped download, which continues from there. */
  Schema.TaggedStruct("Missing", { keptBytes: Schema.Number }),
  Schema.TaggedStruct("Downloading", { receivedBytes: Schema.Number, totalBytes: Schema.Number }),
  Schema.TaggedStruct("Failed", { reason: DownloadFailure }),
  /** An imported workflow's own file that ComfyUI doesn't have and Magnitude doesn't offer. */
  Schema.TaggedStruct("NotAvailable", {}),
  Schema.TaggedStruct("NeedsAddOn", {}),
)
export type ModelFileState = typeof ModelFileState.Type

/** One of a workflow's model files. */
export const ModelFile = Schema.Struct({
  /** Its ID in the workflow. */
  id: Schema.String,
  filename: Schema.String,
  listed: Schema.OptionFromNullOr(Schema.Struct({ ...ModelSizeRef.fields, recommended: Schema.String })),
  state: ModelFileState,
})
export type ModelFile = typeof ModelFile.Type

/** A model file Magnitude downloaded. */
export const DownloadedModel = Schema.Struct({ ...ModelSizeRef.fields, name: Schema.String, label: Schema.String, bytes: Schema.Number, path: Schema.String, usedBy: Schema.Array(Schema.String) })
export type DownloadedModel = typeof DownloadedModel.Type

export class ModelFileRefused extends Schema.TaggedError<ModelFileRefused>()("ModelFileRefused", {
  reason: Schema.Union(
    Schema.TaggedStruct("NotConnected", {}),
    /** ComfyUI is on another computer, whose folders Magnitude can't reach. */
    Schema.TaggedStruct("RemoteComfyUI", {}),
    Schema.TaggedStruct("NoModelsFolder", {}),
    /** ComfyUI doesn't look for models in the chosen folder. */
    Schema.TaggedStruct("FolderNotSearched", { path: Schema.String }),
    Schema.TaggedStruct("NotEnoughSpace", { neededBytes: Schema.Number, freeBytes: Schema.Number }),
    Schema.TaggedStruct("NotListed", {}),
    /** Magnitude didn't download it, or it has changed since. */
    Schema.TaggedStruct("NotOurs", {}),
    Schema.TaggedStruct("CannotWrite", { path: Schema.String }),
  ),
}) {}

/** What was said about one workflow, in order. */
export const WorkflowMessage = Schema.Union(
  Schema.TaggedStruct("User", { text: Schema.String }),
  Schema.TaggedStruct("Assistant", {
    text: Schema.String,
    /** The changes it made, in a few words each. */
    changes: Schema.Array(Schema.String),
    end: Schema.Union(Schema.TaggedStruct("Done", {}), Schema.TaggedStruct("Stopped", {}), Schema.TaggedStruct("Failed", { message: Schema.String })),
  }),
)
export type WorkflowMessage = typeof WorkflowMessage.Type
export const WorkflowConversation = Schema.Struct({
  messages: Schema.Array(WorkflowMessage),
  /** The answer so far, while there is one being written. */
  answering: Schema.OptionFromNullOr(Schema.Struct({ text: Schema.String, changes: Schema.Array(Schema.String) })),
})
export type WorkflowConversation = typeof WorkflowConversation.Type

/** An installed chat model. The assistant works through tools, so it needs one that can use them. */
export const AssistantModel = Schema.Struct({ id: Schema.String, name: Schema.String, usesTools: Schema.Boolean })
export type AssistantModel = typeof AssistantModel.Type
export const AssistantModels = Schema.Struct({ current: Schema.OptionFromNullOr(AssistantModel), installed: Schema.Array(AssistantModel) })
export type AssistantModels = typeof AssistantModels.Type

export class AssistantRefused extends Schema.TaggedError<AssistantRefused>()("AssistantRefused", {
  reason: Schema.Literal("NoModel", "ModelCannotUseTools", "AlreadyAnswering"),
}) {}
