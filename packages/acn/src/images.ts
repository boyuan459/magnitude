import { join } from "node:path"
import { type DownloadedModel, type ImageModel, Images, type ImageStorageFailed, type WorkflowEdit, type WorkflowId } from "@magnitudedev/acn-protocol"
import {
  catalog, catalogFiles, type ComfyConnection, defaultWorkflows, describeEdits, describeModels, type ImageRuns, type ImageStore, makeComfyConnection, makeImageRuns, makeImageStore, makeModelFiles, makeWorkflowStore, type ModelFiles, shippedNodes,
  withRecommendedSizes, type WorkflowStore,
} from "@magnitudedev/image-generation"
import { type Array as Arr, Context, Effect, Layer, Option, Schedule } from "effect"
import { AcnChanges } from "./changes"

/** Where the service keeps its image generation data. */
const imagesDirectory = (dataDir: string) => join(dataDir, "images")

/** The service's connection to the user's ComfyUI. */
export class ImageConnection extends Context.Tag("@magnitudedev/acn/ImageConnection")<ImageConnection, ComfyConnection>() {}

export const makeImageConnectionLive = (dataDir: string) => Layer.scoped(ImageConnection, Effect.gen(function* () {
  const changes = yield* AcnChanges
  const connection = yield* makeComfyConnection({
    directory: imagesDirectory(dataDir),
    // What ComfyUI has decides whether a workflow can run.
    onChange: Effect.all([Images.getComfyConnection, Images.getWorkflow, Images.listImageModels].map(({ _tag }) => changes.publish({ operation: _tag })), { discard: true }),
  })
  // ComfyUI starts and stops on its own, and has no way to tell Magnitude.
  yield* connection.refresh.pipe(Effect.repeat(Schedule.spaced("10 seconds")), Effect.forkScoped)
  return connection
}))

/** The user's workflows, their runs in ComfyUI and the images these made. */
export class ImageStudio extends Context.Tag("@magnitudedev/acn/ImageStudio")<ImageStudio, {
  readonly workflows: WorkflowStore
  readonly runs: ImageRuns
  readonly images: ImageStore
  readonly files: ModelFiles
  readonly models: Effect.Effect<ReadonlyArray<ImageModel>>
  readonly downloadedModels: Effect.Effect<ReadonlyArray<DownloadedModel>, ImageStorageFailed>
}>() {}

export const makeImageStudioLive = (dataDir: string) => Layer.scoped(ImageStudio, Effect.gen(function* () {
  const changes = yield* AcnChanges
  const connection = yield* ImageConnection
  const directory = imagesDirectory(dataDir)
  const announce = (...operations: ReadonlyArray<{ readonly _tag: string }>) => Effect.forEach(operations, ({ _tag }) => changes.publish({ operation: _tag }), { discard: true })
  const gpuBytes = Effect.map(connection.gpu, Option.map(({ vramBytes }) => vramBytes))
  const files = yield* makeModelFiles({ directory, connection, catalog, onChange: announce(Images.listDownloadedImageModels) })
  const workflows = yield* makeWorkflowStore({
    directory: join(directory, "workflows"),
    defaults: Effect.map(gpuBytes, gpu => defaultWorkflows.map(workflow => ({ ...workflow, draft: withRecommendedSizes(workflow.draft, gpu) }))),
    nodes: Effect.map(connection.nodes, Option.getOrElse(() => shippedNodes)),
    files: catalogFiles,
    onChange: () => Effect.zipRight(announce(Images.listWorkflows, Images.getWorkflow), files.refresh),
  })
  const images = yield* makeImageStore({ directory: join(directory, "saved"), onChange: announce(Images.listImages) })
  const runs = yield* makeImageRuns({ directory, connection, workflows, images, files: catalogFiles })
  // Picks up a run that outlived the service, or a ComfyUI that came back.
  yield* runs.recover.pipe(Effect.repeat(Schedule.spaced("5 seconds")), Effect.forkScoped)
  const models = Effect.gen(function* () {
    const state = yield* connection.state
    return describeModels(yield* gpuBytes, state._tag === "Connected" && state.hasGguf)
  })
  const downloadedModels = Effect.gen(function* () {
    const inUse = yield* Effect.flatMap(workflows.list, Effect.forEach(({ id }) => Effect.option(workflows.get(id))))
    return (yield* files.downloaded).map(model => ({
      ...model,
      usedBy: inUse.flatMap(Option.toArray).filter(({ draft }) => draft.files.some(file => file._tag === "Listed" && file.model === model.model && file.size === model.size)).map(({ name }) => name),
    }))
  })
  return { workflows, runs, images, files, models, downloadedModels }
}))

/** Makes edits the user asked for directly. */
export const editAsUser = (workflows: WorkflowStore, id: WorkflowId, edits: Arr.NonEmptyReadonlyArray<WorkflowEdit>) =>
  Effect.flatMap(workflows.get(id), ({ draft }) => workflows.edit(id, edits, { author: "User", summary: describeEdits(draft, edits) }))
