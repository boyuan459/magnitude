import { Rpc } from "@effect/rpc"
import { Schema } from "effect"
import {
  AssistantModels,
  AssistantRefused,
  WhenChatting,
  WorkflowConversation,
  ComfyConnectionState,
  ComfyFolderUnusable,
  DownloadedModel,
  ImageContent,
  ImageId,
  ImageNotFound,
  ImageModel,
  ImagePage,
  ImageRun,
  ImageRunId,
  ImageRunRefused,
  ImageStorageFailed,
  InvalidComfyAddress,
  ModelFile,
  ModelFileRefused,
  ModelSizeRef,
  PictureId,
  PictureRefused,
  PictureSource,
  WorkflowEdit,
  WorkflowEditRefused,
  WorkflowId,
  WorkflowImportRefused,
  WorkflowName,
  WorkflowNotFound,
  WorkflowSummary,
  WorkflowView,
} from "../schemas/images"
import { atMostOnce, replaySafe } from "../transport/recovery"

const GetComfyConnection = Rpc.make("GetComfyConnection", {
  payload: Schema.Struct({}),
  success: ComfyConnectionState,
}).pipe(replaySafe)

/** Tests an address and keeps it, whether or not ComfyUI answers there; the state says what was found. */
const ConnectComfy = Rpc.make("ConnectComfy", {
  payload: Schema.Struct({ address: Schema.String.pipe(Schema.maxLength(2048)) }),
  success: ComfyConnectionState,
  error: Schema.Union(InvalidComfyAddress, ImageStorageFailed),
}).pipe(replaySafe)

/** Goes back to ComfyUI's default address without connecting. */
const ResetComfyAddress = Rpc.make("ResetComfyAddress", {
  payload: Schema.Struct({}),
  success: ComfyConnectionState,
  error: ImageStorageFailed,
}).pipe(replaySafe)

const SetComfyModelsFolder = Rpc.make("SetComfyModelsFolder", {
  payload: Schema.Struct({ path: Schema.String }),
  success: Schema.Struct({}),
  error: Schema.Union(ComfyFolderUnusable, ImageStorageFailed),
}).pipe(atMostOnce)

const workflow = Schema.Struct({ id: WorkflowId })
const workflowErrors = Schema.Union(WorkflowNotFound, WorkflowEditRefused, ImageStorageFailed)

const ListWorkflows = Rpc.make("ListWorkflows", {
  payload: Schema.Struct({}),
  success: Schema.Array(WorkflowSummary),
  error: ImageStorageFailed,
}).pipe(replaySafe)

const GetWorkflow = Rpc.make("GetWorkflow", {
  payload: workflow,
  success: WorkflowView,
  error: Schema.Union(WorkflowNotFound, ImageStorageFailed),
}).pipe(replaySafe)

/** Makes every edit or none, and only if ComfyUI could still run the workflow. */
const EditWorkflow = Rpc.make("EditWorkflow", {
  payload: Schema.Struct({ id: WorkflowId, edits: Schema.NonEmptyArray(WorkflowEdit) }),
  success: WorkflowView,
  error: workflowErrors,
}).pipe(atMostOnce)

const UndoWorkflow = Rpc.make("UndoWorkflow", { payload: workflow, success: WorkflowView, error: workflowErrors }).pipe(atMostOnce)
/** Goes back to the workflow as it began. Undo brings the changes back. */
const ResetWorkflow = Rpc.make("ResetWorkflow", { payload: workflow, success: WorkflowView, error: workflowErrors }).pipe(atMostOnce)

/** Adds a workflow from a file in ComfyUI's API format, if ComfyUI can run it. */
const ImportWorkflow = Rpc.make("ImportWorkflow", {
  payload: Schema.Struct({ name: WorkflowName, text: Schema.String.pipe(Schema.maxLength(5_000_000)) }),
  success: WorkflowView,
  error: Schema.Union(WorkflowImportRefused, WorkflowEditRefused, ImageStorageFailed),
}).pipe(atMostOnce)
/** Only imported workflows can be renamed or deleted. */
const RenameWorkflow = Rpc.make("RenameWorkflow", { payload: Schema.Struct({ id: WorkflowId, name: WorkflowName }), success: WorkflowView, error: workflowErrors }).pipe(atMostOnce)
const DeleteWorkflow = Rpc.make("DeleteWorkflow", { payload: workflow, success: Schema.Struct({}), error: workflowErrors }).pipe(atMostOnce)

const StartImageRun = Rpc.make("StartImageRun", {
  payload: Schema.Struct({ workflow: WorkflowId, whenChatting: WhenChatting }),
  success: ImageRun,
  error: Schema.Union(ImageRunRefused, WorkflowNotFound, ImageStorageFailed),
}).pipe(atMostOnce)

const CancelImageRun = Rpc.make("CancelImageRun", {
  payload: Schema.Struct({ run: ImageRunId }),
  success: Schema.Struct({}),
}).pipe(replaySafe)

/** The latest run since the service started. */
const GetImageRun = Rpc.make("GetImageRun", {
  payload: Schema.Struct({}),
  success: Schema.Struct({ run: Schema.OptionFromNullOr(ImageRun) }),
}).pipe(replaySafe)

const ListImages = Rpc.make("ListImages", {
  payload: Schema.Struct({
    offset: Schema.Number.pipe(Schema.int(), Schema.nonNegative()),
    limit: Schema.Number.pipe(Schema.int(), Schema.between(1, 100)),
  }),
  success: ImagePage,
  error: ImageStorageFailed,
}).pipe(replaySafe)

const imageErrors = Schema.Union(ImageNotFound, ImageStorageFailed)
const GetImage = Rpc.make("GetImage", { payload: Schema.Struct({ id: ImageId }), success: ImageContent, error: imageErrors }).pipe(replaySafe)
/** Deletes Magnitude's copy; ComfyUI's stays. */
const DeleteImage = Rpc.make("DeleteImage", { payload: Schema.Struct({ id: ImageId }), success: Schema.Struct({}), error: imageErrors }).pipe(atMostOnce)

/** Keeps a picture for workflows to start from. The same picture always gets the same ID. */
const AddPicture = Rpc.make("AddPicture", { payload: Schema.Struct({ from: PictureSource }), success: Schema.Struct({ id: PictureId }), error: Schema.Union(PictureRefused, ImageNotFound, ImageStorageFailed) }).pipe(replaySafe)
const GetPicture = Rpc.make("GetPicture", { payload: Schema.Struct({ id: PictureId }), success: ImageContent, error: imageErrors }).pipe(replaySafe)

/** Every model Magnitude offers for images. */
const ListImageModels = Rpc.make("ListImageModels", { payload: Schema.Struct({}), success: Schema.Array(ImageModel) }).pipe(replaySafe)

/** A workflow's model files and what ComfyUI has of them. */
const GetModelFiles = Rpc.make("GetModelFiles", {
  payload: workflow,
  success: Schema.Struct({ files: Schema.Array(ModelFile) }),
  error: Schema.Union(WorkflowNotFound, ImageStorageFailed),
}).pipe(replaySafe)

const modelFileErrors = Schema.Union(ModelFileRefused, ImageStorageFailed)
/** Starts or continues a download; `GetModelFiles` reports how it goes. */
const DownloadModelFile = Rpc.make("DownloadModelFile", { payload: ModelSizeRef, success: Schema.Struct({}), error: modelFileErrors }).pipe(replaySafe)
/** Stops a download, keeping what has arrived. */
const CancelModelFile = Rpc.make("CancelModelFile", { payload: ModelSizeRef, success: Schema.Struct({}) }).pipe(replaySafe)
const ListDownloadedImageModels = Rpc.make("ListDownloadedImageModels", { payload: Schema.Struct({}), success: Schema.Array(DownloadedModel), error: ImageStorageFailed }).pipe(replaySafe)
/** Deletes a file Magnitude downloaded, if nobody changed it since. */
const DeleteModelFile = Rpc.make("DeleteModelFile", { payload: ModelSizeRef, success: Schema.Struct({}), error: modelFileErrors }).pipe(atMostOnce)

/** Asks the assistant to change a workflow; `GetAssistantConversation` reports how it goes. */
const SendAssistantMessage = Rpc.make("SendAssistantMessage", {
  payload: Schema.Struct({ id: WorkflowId, text: Schema.Trim.pipe(Schema.minLength(1), Schema.maxLength(20_000)) }),
  success: Schema.Struct({}),
  error: Schema.Union(AssistantRefused, WorkflowNotFound, ImageStorageFailed),
}).pipe(atMostOnce)
/** Ends the answer being written. Changes it already made stay. */
const StopAssistant = Rpc.make("StopAssistant", { payload: workflow, success: Schema.Struct({}) }).pipe(replaySafe)
const GetAssistantConversation = Rpc.make("GetAssistantConversation", { payload: workflow, success: WorkflowConversation, error: ImageStorageFailed }).pipe(replaySafe)
const GetAssistantModels = Rpc.make("GetAssistantModels", { payload: Schema.Struct({}), success: AssistantModels }).pipe(replaySafe)
const SetAssistantModel = Rpc.make("SetAssistantModel", { payload: Schema.Struct({ model: Schema.String }), success: Schema.Struct({}), error: ImageStorageFailed }).pipe(replaySafe)

export const Images = {
  getComfyConnection: GetComfyConnection,
  connectComfy: ConnectComfy,
  resetComfyAddress: ResetComfyAddress,
  setComfyModelsFolder: SetComfyModelsFolder,
  listWorkflows: ListWorkflows,
  getWorkflow: GetWorkflow,
  editWorkflow: EditWorkflow,
  undoWorkflow: UndoWorkflow,
  resetWorkflow: ResetWorkflow,
  importWorkflow: ImportWorkflow,
  renameWorkflow: RenameWorkflow,
  deleteWorkflow: DeleteWorkflow,
  startImageRun: StartImageRun,
  cancelImageRun: CancelImageRun,
  getImageRun: GetImageRun,
  listImages: ListImages,
  getImage: GetImage,
  deleteImage: DeleteImage,
  addPicture: AddPicture,
  getPicture: GetPicture,
  listImageModels: ListImageModels,
  getModelFiles: GetModelFiles,
  downloadModelFile: DownloadModelFile,
  cancelModelFile: CancelModelFile,
  listDownloadedImageModels: ListDownloadedImageModels,
  deleteModelFile: DeleteModelFile,
  sendAssistantMessage: SendAssistantMessage,
  stopAssistant: StopAssistant,
  getAssistantConversation: GetAssistantConversation,
  getAssistantModels: GetAssistantModels,
  setAssistantModel: SetAssistantModel,
}
