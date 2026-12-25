import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { type DownloadedModel, type ImageModel, Images, type ImageStorageFailed, ModelFile, type WorkflowEdit, WorkflowId, WorkflowImportRefused, type WorkflowNotFound } from "@magnitudedev/acn-protocol"
import {
  announceChanges, catalog, catalogFiles, type ComfyConnection, defaultWorkflows, describeEdits, describeModels, type ImageRuns, type ImageStore, makeComfyConnection, makeImageRuns, makeImageStore, makeModelFiles, makeWorkflowStore, type ModelFiles, readWorkflowFile, shippedNodes,
  withRecommendedSizes, type WorkflowStore,
} from "@magnitudedev/image-generation"
import { type Array as Arr, Context, Effect, Either, Layer, Option, Ref, Schedule, Schema } from "effect"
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
    onChange: Effect.all([Images.getComfyConnection, Images.getWorkflow, Images.listImageModels, Images.getModelFiles].map(({ _tag }) => changes.publish({ operation: _tag })), { discard: true }),
  })
  // ComfyUI starts and stops on its own, and has no way to tell Magnitude.
  yield* connection.refresh.pipe(Effect.repeat(Schedule.spaced("10 seconds")), Effect.forkScoped)
  return connection
}))

const sameFiles = Schema.equivalence(Schema.Array(ModelFile))

/** The user's workflows, their runs in ComfyUI and the images these made. */
export class ImageStudio extends Context.Tag("@magnitudedev/acn/ImageStudio")<ImageStudio, {
  readonly workflows: WorkflowStore
  readonly runs: ImageRuns
  readonly images: ImageStore
  readonly files: ModelFiles
  readonly modelFilesOf: (id: WorkflowId) => Effect.Effect<ReadonlyArray<ModelFile>, WorkflowNotFound | ImageStorageFailed>
  readonly models: Effect.Effect<ReadonlyArray<ImageModel>>
  readonly downloadedModels: Effect.Effect<ReadonlyArray<DownloadedModel>, ImageStorageFailed>
}>() {}

export const makeImageStudioLive = (dataDir: string) => Layer.scoped(ImageStudio, Effect.gen(function* () {
  const changes = yield* AcnChanges
  const connection = yield* ImageConnection
  const directory = imagesDirectory(dataDir)
  const announce = (...operations: ReadonlyArray<{ readonly _tag: string }>) => Effect.forEach(operations, ({ _tag }) => changes.publish({ operation: _tag }), { discard: true })
  const files = yield* makeModelFiles({ directory, connection, catalog, onChange: announce(Images.getModelFiles, Images.listDownloadedImageModels) })
  const workflows = yield* makeWorkflowStore({
    directory: join(directory, "workflows"),
    defaults: Effect.map(connection.gpuBytes, gpu => defaultWorkflows.map(workflow => ({ ...workflow, draft: withRecommendedSizes(workflow.draft, gpu) }))),
    nodes: Effect.map(connection.nodes, Option.getOrElse(() => shippedNodes)),
    files: catalogFiles,
    onChange: () => announce(Images.listWorkflows, Images.getWorkflow, Images.getModelFiles),
  })
  const images = yield* makeImageStore({ directory: join(directory, "saved"), onChange: announce(Images.listImages) })
  const runs = yield* makeImageRuns({ directory, connection, workflows, images, files: catalogFiles })
  // Picks up a run that outlived the service, or a ComfyUI that came back.
  yield* runs.recover.pipe(Effect.repeat(Schedule.spaced("5 seconds")), Effect.forkScoped)
  yield* announceChanges(runs.changes, announce(Images.getImageRun)).pipe(Effect.forkScoped)

  /** What clients were last told, so they hear about files that come and go without Magnitude. */
  const told = yield* Ref.make<ReadonlyMap<WorkflowId, ReadonlyArray<ModelFile>>>(new Map())
  const modelFilesOf = (id: WorkflowId) => workflows.get(id).pipe(
    Effect.flatMap(({ draft }) => files.state(draft)),
    Effect.tap(found => Ref.update(told, map => new Map(map).set(id, found))),
  )
  yield* Effect.gen(function* () {
    const before = yield* Ref.get(told)
    yield* Effect.forEach(before.keys(), modelFilesOf, { discard: true }).pipe(Effect.ignore)
    const after = yield* Ref.get(told)
    if ([...before].some(([id, found]) => !sameFiles(found, after.get(id) ?? []))) yield* announce(Images.getModelFiles)
  }).pipe(Effect.repeat(Schedule.spaced("5 seconds")), Effect.forkScoped)

  const models = Effect.gen(function* () {
    const state = yield* connection.state
    return describeModels(yield* connection.gpuBytes, state._tag === "Connected" && state.hasGguf)
  })
  const downloadedModels = Effect.gen(function* () {
    const inUse = yield* Effect.flatMap(workflows.list, Effect.forEach(({ id }) => Effect.option(workflows.get(id))))
    return (yield* files.downloaded).map(model => ({
      ...model,
      usedBy: inUse.flatMap(Option.toArray).filter(({ draft }) => draft.files.some(file => file._tag === "Listed" && file.model === model.model && file.size === model.size)).map(({ name }) => name),
    }))
  })
  return { workflows, runs, images, files, modelFilesOf, models, downloadedModels }
}))

/** Makes edits the user asked for directly. */
export const editAsUser = (workflows: WorkflowStore, id: WorkflowId, edits: Arr.NonEmptyReadonlyArray<WorkflowEdit>) =>
  Effect.flatMap(workflows.get(id), ({ draft }) => workflows.edit(id, edits, { author: "User", summary: describeEdits(draft, edits) }))

/** Adds a workflow from a file the user chose. */
export const importWorkflow = (connection: ComfyConnection, workflows: WorkflowStore, name: string, text: string) => Effect.gen(function* () {
  const refused = (reason: WorkflowImportRefused["reason"]) => new WorkflowImportRefused({ reason })
  const nodes = yield* Effect.flatMap(connection.nodes, Effect.mapError(() => refused({ _tag: "NeverConnected" })))
  const draft = yield* Either.mapLeft(readWorkflowFile(text, nodes, catalog), refused)
  return yield* workflows.add(WorkflowId.make(`imported-${randomUUID()}`), name, draft)
})
