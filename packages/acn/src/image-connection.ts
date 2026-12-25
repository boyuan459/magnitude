import { join } from "node:path"
import { Images } from "@magnitudedev/acn-protocol"
import { type ComfyConnection, makeComfyConnection } from "@magnitudedev/image-generation"
import { Context, Effect, Layer, Schedule } from "effect"
import { AcnChanges } from "./changes"

/** Where the service keeps its image generation data. */
export const imagesDirectory = (dataDir: string) => join(dataDir, "images")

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
