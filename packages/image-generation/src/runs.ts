import { randomInt, randomUUID } from "node:crypto"
import { FileSystem, Path } from "@effect/platform"
import {
  type ComfyError, type ImageRun, ImageRunId, ImageRunRefused, ImageStorageFailed, isRunActive, type RunFailure, type RunState, WorkflowDraft, type WorkflowFile, WorkflowId, WorkflowNotFound,
} from "@magnitudedev/acn-protocol"
import { writeFileAtomic } from "@magnitudedev/utils/atomic-file"
import { Clock, Duration, Effect, Either, Fiber, Option, Ref, Schedule, Schema, Stream, SubscriptionRef, type Scope } from "effect"
import { fillGraph, inputSpecs, type KnownFiles } from "./check"
import type { ComfyClient, RunOutcome } from "./comfy-client"
import type { ComfyConnection } from "./connection"
import type { ImageStore } from "./image-store"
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
  readonly start: (workflow: WorkflowId) => Effect.Effect<ImageRun, ImageRunRefused | WorkflowNotFound | ImageStorageFailed>
  readonly cancel: (run: ImageRunId) => Effect.Effect<void>
  /** The latest run since the service started. */
  readonly current: Effect.Effect<Option.Option<ImageRun>>
  readonly changes: Stream.Stream<Option.Option<ImageRun>>
  /** Settles a run left from before a restart of the service or of ComfyUI, if ComfyUI is connected. */
  readonly recover: Effect.Effect<void>
}

/** ComfyUI's name for a file it has, which may be in a subfolder; none when it has no such file. */
const installedName = (choices: ReadonlyArray<unknown>, filename: string): Option.Option<string> => {
  const names = choices.filter((name): name is string => typeof name === "string")
  return Option.fromNullable(names.find(name => name === filename) ?? names.find(name => name.split(/[\\/]/).at(-1) === filename))
}

/** Where ComfyUI has each of a workflow's model files at this moment, by file ID. */
export const locateFiles = (client: ComfyClient, draft: WorkflowDraft, known: KnownFiles): Effect.Effect<ReadonlyMap<string, { readonly filename: string; readonly installed: Option.Option<string> }>, ComfyError> =>
  Effect.forEach(draft.files, (file: WorkflowFile) => Effect.gen(function* () {
    const listed = file._tag === "Listed" ? known(file.model, file.size) : Option.none()
    const filename = file._tag === "LocalOnly" ? file.filename : Option.match(listed, { onNone: () => file.model, onSome: ({ filename }) => filename })
    const loader = Option.match(listed, { onNone: () => draft.graph[file.at.node]?.class_type ?? "", onSome: ({ loader }) => loader })
    const choices = Option.flatMap(yield* client.nodeInfo(loader), node => Option.fromNullable(inputSpecs(node, {}).get(file.at.input)?.limits.options))
    return [file.id, { filename, installed: Option.flatMap(choices, options => installedName(Array.isArray(options) ? options : [], filename)) }] as const
  }), { concurrency: 4 }).pipe(Effect.map(entries => new Map(entries)))

const failureOf = (outcome: Extract<RunOutcome, { _tag: "Failed" }>): RunFailure =>
  /OutOfMemory/i.test(outcome.exceptionType) || /out of memory/i.test(outcome.message)
    ? { _tag: "OutOfMemory" }
    : { _tag: "Failed", message: outcome.message.trim() || "ComfyUI couldn’t finish the image." }

export const makeImageRuns = (options: {
  readonly directory: string
  readonly connection: ComfyConnection
  readonly workflows: WorkflowStore
  readonly images: ImageStore
  readonly files: KnownFiles
  /** How long ComfyUI may stay silent before a run is given up. */
  readonly giveUpAfter?: Duration.DurationInput
}): Effect.Effect<ImageRuns, never, FileSystem.FileSystem | Path.Path | Scope.Scope> => Effect.gen(function* () {
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
  const scope = yield* Effect.scope
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(options.directory, "run.json")
  const state = yield* SubscriptionRef.make(Option.none<ImageRun>())
  const active = yield* Ref.make(Option.none<{ readonly client: ComfyClient; readonly pending: PendingRun; readonly fiber: Fiber.RuntimeFiber<void> }>())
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
    // Previews go to ComfyUI's temporary folder.
    const pictures = yield* Effect.forEach(outcome.images.filter(({ type }) => type === "output"), image => Effect.map(client.view(image), bytes => ({ name: image.filename, bytes })), { concurrency: 4 })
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
      yield* Effect.raceFirst(Fiber.join(live).pipe(Effect.zipRight(Effect.sleep("100 millis"))), Effect.sleep(Math.min(1000, patience / 4)))
    }
  }).pipe(Effect.scoped)

  const begin = (client: ComfyClient, pending: PendingRun, work: Effect.Effect<void>) => Effect.gen(function* () {
    yield* show(pending, { _tag: "Waiting" })
    const fiber = yield* Effect.forkIn(work, scope)
    yield* Ref.set(active, Option.some({ client, pending, fiber }))
  })
  /** Follows the remembered run, if there is one; its image may be waiting in ComfyUI. */
  const resume = (client: ComfyClient) => Effect.flatMap(remembered, Option.match({
    onNone: () => Effect.succeed(false),
    onSome: pending => begin(client, pending, follow(client, pending)).pipe(Effect.as(true)),
  }))
  const isActive = Effect.map(SubscriptionRef.get(state), Option.exists(isRunActive))

  return {
    current: SubscriptionRef.get(state),
    changes: state.changes,
    start: (id) => Effect.gen(function* () {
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
      const missing = [
        ...[...files.values()].flatMap(({ filename, installed }) => Option.isNone(installed) ? [filename] : []),
        ...draft.settings.flatMap(setting => setting._tag === "Image" && setting.value === null ? [setting.label] : []),
      ]
      if (missing.length > 0) return yield* refuse({ _tag: "NotReady", missing })

      const seed = draft.settings.flatMap(setting => setting._tag === "Seed" && setting.value !== null ? [setting.value] : [])[0] ?? randomInt(2 ** 47)
      const pending: PendingRun = { id: ImageRunId.make(randomUUID()), workflow: { id, name }, draft, seed }
      const nameOf = (file: WorkflowFile, otherwise: string) => Option.getOrElse(files.get(file.id)?.installed ?? Option.none(), () => otherwise)
      const placed: WorkflowDraft = { ...draft, files: draft.files.map(file => file._tag === "LocalOnly" ? { ...file, filename: nameOf(file, file.filename) } : file) }
      const graph = fillGraph(placed, (model, size) => Option.map(options.files(model, size), found => {
        const file = draft.files.find(file => file._tag === "Listed" && file.model === model && file.size === size)
        return { ...found, filename: file === undefined ? found.filename : nameOf(file, found.filename) }
      }), { seed, images: {} })

      // Remembered first, so a finished image is never lost to a restart in between.
      yield* remember(pending)
      yield* begin(client, pending, client.submit(pending.id, graph).pipe(
        Effect.matchEffect({
          onSuccess: () => follow(client, pending),
          onFailure: error => error._tag === "ComfyRejected"
            ? forget.pipe(Effect.zipRight(fail(pending, { _tag: "Rejected", reasons: Object.values(error.nodeErrors).flat().length > 0 ? Object.values(error.nodeErrors).flat() : [error.message] })))
            // It may have arrived all the same.
            : follow(client, pending),
        }),
      ))
      return { id: pending.id, workflow: id, state: { _tag: "Waiting" } } satisfies ImageRun
    }).pipe(lock.withPermits(1)),
    cancel: (id) => Effect.gen(function* () {
      const running = yield* Ref.get(active)
      if (!(yield* isActive) || Option.isNone(running) || running.value.pending.id !== id) return
      const { client, pending, fiber } = running.value
      yield* Fiber.interrupt(fiber)
      yield* client.cancel(id).pipe(
        // ComfyUI stops at the next step, and holds the graphics card until then.
        Effect.zipRight(client.queue.pipe(Effect.repeat({ until: jobs => !jobs.includes(id), schedule: Schedule.spaced("200 millis") }))),
        Effect.timeout("10 seconds"), Effect.ignore,
      )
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
