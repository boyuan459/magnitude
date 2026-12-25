import { join } from "node:path"
import { Images, type WorkflowEdit, type WorkflowId } from "@magnitudedev/acn-protocol"
import {
  catalogFiles, type ComfyConnection, defaultWorkflows, describeEdits, type ImageRuns, type ImageStore, makeComfyConnection, makeImageRuns, makeImageStore, makeWorkflowStore, shippedNodes,
  type WorkflowStore,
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
    onChange: Effect.all([Images.getComfyConnection, Images.getWorkflow].map(({ _tag }) => changes.publish({ operation: _tag })), { discard: true }),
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
}>() {}

export const makeImageStudioLive = (dataDir: string) => Layer.scoped(ImageStudio, Effect.gen(function* () {
  const changes = yield* AcnChanges
  const connection = yield* ImageConnection
  const directory = imagesDirectory(dataDir)
  const announce = (...operations: ReadonlyArray<{ readonly _tag: string }>) => Effect.forEach(operations, ({ _tag }) => changes.publish({ operation: _tag }), { discard: true })
  const workflows = yield* makeWorkflowStore({
    directory: join(directory, "workflows"),
    defaults: defaultWorkflows,
    nodes: Effect.map(connection.nodes, Option.getOrElse(() => shippedNodes)),
    files: catalogFiles,
    onChange: () => announce(Images.listWorkflows, Images.getWorkflow),
  })
  const images = yield* makeImageStore({ directory: join(directory, "saved"), onChange: announce(Images.listImages) })
  const runs = yield* makeImageRuns({ directory, connection, workflows, images, files: catalogFiles })
  // Picks up a run that outlived the service, or a ComfyUI that came back.
  yield* runs.recover.pipe(Effect.repeat(Schedule.spaced("5 seconds")), Effect.forkScoped)
  return { workflows, runs, images }
}))

/** Makes edits the user asked for directly. */
export const editAsUser = (workflows: WorkflowStore, id: WorkflowId, edits: Arr.NonEmptyReadonlyArray<WorkflowEdit>) =>
  Effect.flatMap(workflows.get(id), ({ draft }) => workflows.edit(id, edits, { author: "User", summary: describeEdits(draft, edits) }))
