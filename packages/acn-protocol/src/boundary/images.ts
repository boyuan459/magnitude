import { Rpc } from "@effect/rpc"
import { Schema } from "effect"
import {
  ComfyConnectionState,
  ComfyFolderUnusable,
  ImageContent,
  ImageId,
  ImageNotFound,
  ImagePage,
  ImageRun,
  ImageRunId,
  ImageRunRefused,
  ImageStorageFailed,
  InvalidComfyAddress,
  WorkflowEdit,
  WorkflowEditRefused,
  WorkflowId,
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

const StartImageRun = Rpc.make("StartImageRun", {
  payload: Schema.Struct({ workflow: WorkflowId }),
  success: ImageRun,
  error: Schema.Union(ImageRunRefused, WorkflowNotFound, ImageStorageFailed),
}).pipe(atMostOnce)

const CancelImageRun = Rpc.make("CancelImageRun", {
  payload: Schema.Struct({ run: ImageRunId }),
  success: Schema.Struct({}),
}).pipe(replaySafe)

/** The latest run since the service started, now and whenever it changes. */
const WatchImageRun = Rpc.make("WatchImageRun", {
  payload: Schema.Struct({}),
  success: Schema.Struct({ run: Schema.OptionFromNullOr(ImageRun) }),
  stream: true,
})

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
  startImageRun: StartImageRun,
  cancelImageRun: CancelImageRun,
  watchImageRun: WatchImageRun,
  listImages: ListImages,
  getImage: GetImage,
  deleteImage: DeleteImage,
}
