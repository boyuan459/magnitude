import { randomInt, randomUUID } from "node:crypto"
import { FileSystem, Path } from "@effect/platform"
import {
  type ComfyError, type ImageRun, ImageRunId, ImageRunRefused, ImageStorageFailed, isRunActive, type RunFailure, type RunState, type WhenChatting, WorkflowDraft, type WorkflowFile, WorkflowId, WorkflowNotFound,
} from "@magnitudedev/acn-protocol"
import { writeFileAtomic } from "@magnitudedev/utils/atomic-file"
import { Clock, Duration, Effect, Either, Fiber, Option, Ref, Schedule, Schema, Stream, SubscriptionRef, type Scope } from "effect"
import { fillGraph, type KnownFiles } from "./check"
import type { ComfyClient, RunOutcome } from "./comfy-client"
import type { ComfyConnection } from "./connection"
import type { ImageStore } from "./image-store"
import type { PictureStore } from "./pictures"
import { locateFiles } from "./model-files"
import type { WorkflowStore } from "./workflow-store"

/** A run ComfyUI has been or is about to be given, kept until its outcome is known. */
const PendingRun = Schema.Struct({
  id: ImageRunId,
  workflow: Schema.Struct({ id: WorkflowId, name: Schema.String }),
  draft: WorkflowDraft,
  seed: Schema.Number,
})
type PendingRun = typeof PendingRun.Type

export interface ImageRuns {
  /** Sends the workflow to ComfyUI. Its progress is in `current`. */
  readonly start: (workflow: WorkflowId, whenChatting: WhenChatting) => Effect.Effect<ImageRun, ImageRunRefused | WorkflowNotFound | ImageStorageFailed>
  readonly cancel: (run: ImageRunId) => Effect.Effect<void>
  /** The latest run since the service started. */
  readonly current: Effect.Effect<Option.Option<ImageRun>>
  readonly changes: Stream.Stream<Option.Option<ImageRun>>
  /** Settles a run left from before a restart of the service or of ComfyUI, if ComfyUI is connected. */
  readonly recover: Effect.Effect<void>
}

/** The graphics card, which ComfyUI may share with a chat model. */
export interface SharedGpu {
  /** Whether a chat model is loading or answering. */
  readonly chatIsBusy: Effect.Effect<boolean>
  /** Does the work once the card is free of chat models, and keeps it so meanwhile. */
  readonly use: (stopChat: boolean, work: Effect.Effect<void>) => Effect.Effect<void>
  /** For work ComfyUI has already: doesn't wait, but keeps new chats off the card meanwhile. */
  readonly join: (work: Effect.Effect<void>) => Effect.Effect<void>
}

const failureOf = (outcome: Extract<RunOutcome, { _tag: "Failed" }>): RunFailure =>
  /OutOfMemory/i.test(outcome.exceptionType) || /out of memory/i.test(outcome.message)
    ? { _tag: "OutOfMemory" }
    : { _tag: "Failed", message: outcome.message.trim() || "ComfyUI couldn’t finish the image." }

export const makeImageRuns = (options: {
  readonly directory: string
  readonly connection: ComfyConnection
  readonly workflows: WorkflowStore
  readonly images: ImageStore
  readonly pictures: PictureStore
  readonly files: KnownFiles
  readonly gpu: SharedGpu
  /** How long ComfyUI may stay silent before a run is given up. */
  readonly giveUpAfter?: Duration.DurationInput
}): Effect.Effect<ImageRuns, never, FileSystem.FileSystem | Path.Path | Scope.Scope> => Effect.gen(function* () {
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
  const scope = yield* Effect.scope
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(options.directory, "run.json")
  const state = yield* SubscriptionRef.make(Option.none<ImageRun>())
  const active = yield* Ref.make(Option.none<{ readonly client: ComfyClient; readonly pending: PendingRun; readonly fiber: Fiber.RuntimeFiber<void>; readonly cancelled: Ref.Ref<boolean> }>())
  const lock = yield* Effect.makeSemaphore(1)

  const failed = (error: { readonly message: string }) => new ImageStorageFailed({ message: `Couldn’t save the run: ${error.message}` })
  const remember = (pending: PendingRun) => Schema.encode(Schema.parseJson(PendingRun))(pending).pipe(
    Effect.flatMap(text => writeFileAtomic(file, text)), Effect.mapError(failed), Effect.provide(context))
  const forget = fs.remove(file, { force: true }).pipe(Effect.catchAll(error => Effect.logWarning(`Couldn’t clear the finished run: ${error.message}`)))
  const remembered = fs.exists(file).pipe(
    Effect.flatMap(exists => exists ? fs.readFileString(file).pipe(Effect.flatMap(Schema.decode(Schema.parseJson(PendingRun))), Effect.map(Option.some)) : Effect.succeed(Option.none<PendingRun>())),
    Effect.catchAll(error => Effect.logWarning(`Couldn’t read the last run: ${error.message}`).pipe(Effect.zipRight(forget), Effect.as(Option.none<PendingRun>()))),
  )
  const show = ({ id, workflow }: PendingRun, next: RunState) => SubscriptionRef.set(state, Option.some<ImageRun>({ id, workflow: workflow.id, state: next }))
  const fail = (pending: PendingRun, failure: RunFailure) => show(pending, { _tag: "Failed", failure })

  const conclude = (client: ComfyClient, pending: PendingRun, outcome: RunOutcome) => Effect.gen(function* () {
    if (outcome._tag === "Failed") return yield* forget.pipe(Effect.zipRight(fail(pending, failureOf(outcome))))
    yield* show(pending, { _tag: "Saving" })
    // Previews on the way go to ComfyUI's temporary folder. Some workflows end in one.
    const made = outcome.images.filter(({ node, type }) => type === "output" || node === pending.draft.output)
    if (made.length === 0) return yield* forget.pipe(Effect.zipRight(fail(pending, { _tag: "Failed", message: "The workflow finished without making a picture." })))
    const fetched = yield* Effect.forEach(made, image => Effect.map(client.view(image), Option.map(bytes => ({ name: image.filename, bytes }))), { concurrency: 4 })
    const pictures = fetched.flatMap(Option.toArray)
    if (pictures.length === 0) return yield* forget.pipe(Effect.zipRight(fail(pending, { _tag: "Lost" })))
    const images = yield* options.images.save(pending, pictures)
    yield* forget
    yield* show(pending, { _tag: "Finished", images })
  })

  /** How a run ended, or whether ComfyUI still has it at all. */
  const outcomeOf = (client: ComfyClient, { id }: PendingRun): Effect.Effect<RunOutcome | "Busy" | "Lost", ComfyError> => Effect.gen(function* () {
    const ended = yield* client.history(id)
    if (Option.isSome(ended)) return ended.value
    if ((yield* client.queue).includes(id)) return "Busy" as const
    // It may have ended between the two looks.
    return Option.getOrElse(yield* client.history(id), () => "Lost" as const)
  })

  /** Follows a run until it ends. ComfyUI's history decides; the progress connection only makes it livelier. */
  const follow = (client: ComfyClient, pending: PendingRun) => Effect.gen(function* () {
    const total = Math.max(1, Object.keys(pending.draft.graph).length)
    const live = yield* client.progress(pending.id).pipe(
      Stream.runForEach(({ finishedNodes, runningFraction }) => show(pending, { _tag: "Running", fraction: Math.min(1, (finishedNodes + runningFraction) / total) })),
      Effect.retry(Schedule.spaced("1 second")),
      Effect.orElse(() => Effect.void),
      Effect.fork,
    )
    /** Stops the progress reports first, so a late one can't make an ended run look busy. */
    const end = <E>(work: Effect.Effect<void, E>) => Fiber.interrupt(live).pipe(Effect.zipRight(work))
    const patience = Duration.toMillis(options.giveUpAfter ?? "30 seconds")
    let silentSince = Option.none<number>()
    while (true) {
      const settled = yield* outcomeOf(client, pending).pipe(
        Effect.tap(outcome => typeof outcome === "string" ? Effect.void : end(conclude(client, pending, outcome))),
        Effect.either,
      )
      if (Either.isRight(settled)) {
        if (settled.right === "Lost") return yield* end(forget.pipe(Effect.zipRight(fail(pending, { _tag: "Lost" }))))
        if (settled.right !== "Busy") return
        silentSince = Option.none()
      } else if (settled.left._tag === "ImageStorageFailed") {
        return yield* end(forget.pipe(Effect.zipRight(fail(pending, { _tag: "Failed", message: settled.left.message }))))
      } else {
        const now = yield* Clock.currentTimeMillis
        const since = Option.getOrElse(silentSince, () => now)
        silentSince = Option.some(since)
        // The run stays remembered, so its result is saved if ComfyUI comes back with it.
        if (now - since >= patience) return yield* end(fail(pending, { _tag: "StoppedResponding" }))
      }
      yield* Effect.raceFirst(Fiber.await(live).pipe(Effect.zipRight(Effect.sleep("100 millis"))), Effect.sleep(Math.min(1000, patience / 4)))
    }
  }).pipe(Effect.scoped)

  /** Takes a run's job off ComfyUI. It stops at the next step, and holds the graphics card until then. */
  const stopJob = (client: ComfyClient, { id }: PendingRun) => client.cancel(id).pipe(
    Effect.zipRight(client.queue.pipe(Effect.repeat({ until: jobs => !jobs.includes(id), schedule: Schedule.spaced("200 millis") }))),
    Effect.timeout("10 seconds"), Effect.ignore,
    // Runs while the work is being interrupted, where a time limit only works in a fiber of its own.
    Effect.interruptible, Effect.forkDaemon, Effect.flatMap(Fiber.await), Effect.asVoid,
  )
  /** Works on a run while `hold` keeps the graphics card. A cancelled job is gone before the card is given up; a job outlives the service. */
  const begin = (client: ComfyClient, pending: PendingRun, hold: (work: Effect.Effect<void>) => Effect.Effect<void>, work: Effect.Effect<void>) => Effect.gen(function* () {
    yield* show(pending, { _tag: "Waiting" })
    const cancelled = yield* Ref.make(false)
    const fiber = yield* Effect.forkIn(hold(work.pipe(Effect.onInterrupt(() => Effect.whenEffect(stopJob(client, pending), Ref.get(cancelled))))), scope)
    yield* Ref.set(active, Option.some({ client, pending, fiber, cancelled }))
  })
  /** Follows the remembered run, if there is one; its image may be waiting in ComfyUI. */
  const resume = (client: ComfyClient) => Effect.flatMap(remembered, Option.match({
    onNone: () => Effect.succeed(false),
    onSome: pending => begin(client, pending, options.gpu.join, follow(client, pending)).pipe(Effect.as(true)),
  }))
  const isActive = Effect.map(SubscriptionRef.get(state), Option.exists(isRunActive))

  return {
    current: SubscriptionRef.get(state),
    changes: state.changes,
    start: (id, whenChatting) => Effect.gen(function* () {
      const refuse = (reason: ImageRunRefused["reason"]) => new ImageRunRefused({ reason })
      if (yield* isActive) return yield* refuse({ _tag: "AlreadyRunning" })
      const connected = yield* options.connection.client
      if (Option.isNone(connected)) return yield* refuse({ _tag: "NotConnected" })
      const client = connected.value
      // Starting would forget a run whose outcome isn't known yet.
      if (yield* resume(client)) return yield* refuse({ _tag: "AlreadyRunning" })
      const draft = yield* options.workflows.getValid(id).pipe(Effect.catchTag("WorkflowEditRefused", ({ reasons }) => refuse({ _tag: "Invalid", reasons })))
      const { name } = yield* options.workflows.get(id)
      const files = yield* locateFiles(client, draft, options.files).pipe(Effect.mapError(() => refuse({ _tag: "NotConnected" })))
      const chosen = draft.settings.flatMap(setting => setting._tag === "Image" ? [setting] : [])
      const pictures = yield* Effect.forEach(chosen, ({ label, value }) => value === null
        ? Effect.succeed({ label, picture: Option.none() })
        : options.pictures.read(value).pipe(Effect.map(({ bytes }) => ({ id: value, bytes })), Effect.asSome, Effect.catchTag("ImageNotFound", () => Effect.succeedNone), Effect.map(picture => ({ label, picture }))))
      const missing = [
        ...[...files.values()].flatMap(({ filename, installed }) => Option.isNone(installed) ? [filename] : []),
        ...pictures.flatMap(({ label, picture }) => Option.isNone(picture) ? [label] : []),
      ]
      if (missing.length > 0) return yield* refuse({ _tag: "NotReady", missing })
      if (whenChatting === "Ask" && (yield* options.gpu.chatIsBusy)) return yield* refuse({ _tag: "ChatIsBusy" })

      const seed = draft.settings.flatMap(setting => setting._tag === "Seed" && setting.value !== null ? [setting.value] : [])[0] ?? randomInt(2 ** 47)
      const pending: PendingRun = { id: ImageRunId.make(randomUUID()), workflow: { id, name }, draft, seed }
      const nameOf = (file: WorkflowFile, otherwise: string) => Option.getOrElse(files.get(file.id)?.installed ?? Option.none(), () => otherwise)
      const placed: WorkflowDraft = { ...draft, files: draft.files.map(file => file._tag === "LocalOnly" ? { ...file, filename: nameOf(file, file.filename) } : file) }
      const graphWith = (images: Readonly<Record<string, string>>) => fillGraph(placed, (model, size) => Option.map(options.files(model, size), found => {
        const file = draft.files.find(file => file._tag === "Listed" && file.model === model && file.size === size)
        return { ...found, filename: file === undefined ? found.filename : nameOf(file, found.filename) }
      }), { seed, images })
      const uploaded = Effect.map(Effect.forEach(pictures.flatMap(({ picture }) => Option.toArray(picture)), ({ id, bytes }) => Effect.map(client.uploadImage(id, bytes), name => [id, name] as const)), Object.fromEntries<string>)

      // Remembered first, so a finished image is never lost to a restart in between.
      yield* remember(pending)
      yield* begin(client, pending, work => options.gpu.use(whenChatting === "Stop", work), uploaded.pipe(Effect.matchEffect({
        onFailure: () => forget.pipe(Effect.zipRight(fail(pending, { _tag: "Failed", message: "The picture couldn’t be sent to ComfyUI." }))),
        onSuccess: images => client.submit(pending.id, graphWith(images)).pipe(
          Effect.matchEffect({
            onSuccess: () => follow(client, pending),
            onFailure: error => error._tag === "ComfyRejected"
              ? forget.pipe(Effect.zipRight(fail(pending, { _tag: "Rejected", reasons: Object.values(error.nodeErrors).flat().length > 0 ? Object.values(error.nodeErrors).flat() : [error.message] })))
              // It may have arrived all the same.
              : follow(client, pending),
          }),
        ),
      })))
      return { id: pending.id, workflow: id, state: { _tag: "Waiting" } } satisfies ImageRun
    }).pipe(lock.withPermits(1)),
    cancel: (id) => Effect.gen(function* () {
      const running = yield* Ref.get(active)
      if (!(yield* isActive) || Option.isNone(running) || running.value.pending.id !== id) return
      const { pending, fiber, cancelled } = running.value
      yield* Ref.set(cancelled, true)
      yield* Fiber.interrupt(fiber)
      yield* forget
      yield* show(pending, { _tag: "Cancelled" })
    }).pipe(lock.withPermits(1)),
    recover: Effect.gen(function* () {
      if (yield* isActive) return
      const client = yield* options.connection.client
      if (Option.isSome(client)) yield* resume(client.value)
    }).pipe(lock.withPermits(1)),
  }
})
