import { createHash } from "node:crypto"
import { statfs } from "node:fs/promises"
import { FileSystem, HttpClient, Path } from "@effect/platform"
import {
  type ComfyError, type DownloadedModel, type DownloadFailure, ImageStorageFailed, ModelFile, ModelFileRefused, type ModelFileState, ModelSizeRef, type WorkflowDraft,
} from "@magnitudedev/acn-protocol"
import { type ArtifactDownloadError, type ArtifactDownloadPolicy, downloadArtifact, partialDirectoryName } from "@magnitudedev/release"
import { writeFileAtomic } from "@magnitudedev/utils/atomic-file"
import { Effect, Fiber, Option, PubSub, Ref, Schema, type Scope, Stream, SubscriptionRef } from "effect"
import { type CatalogModel, fileNameOf, filesOf, findSize, type ModelSize } from "./catalog"
import { inputSpecs, type KnownFiles } from "./check"
import type { ComfyClient } from "./comfy-client"
import type { ComfyConnection } from "./connection"
import { recommendedFor } from "./sizes"

const CHUNK_BYTES = 64 * 1024 * 1024
/** Large files over slow connections take hours; only silence means something is wrong. */
const downloadPolicy: ArtifactDownloadPolicy = {
  retryDelay: "1 second", retryMaxDelay: "30 seconds", retryWindow: "2 minutes", attemptTimeout: "24 hours", stallTimeout: "60 seconds", totalTimeout: "24 hours",
}

/** ComfyUI's name for a file it has, which may be in a subfolder; none when it has no such file. */
const installedName = (choices: ReadonlyArray<unknown>, filename: string): Option.Option<string> => {
  const names = choices.filter((name): name is string => typeof name === "string")
  return Option.fromNullable(names.find(name => name === filename) ?? names.find(name => name.split(/[\\/]/).at(-1) === filename))
}

export interface LocatedFile {
  readonly filename: string
  /** ComfyUI's name for it, when it has it. */
  readonly installed: Option.Option<string>
  /** Whether ComfyUI has the node that loads it. */
  readonly loadable: boolean
}

/** What ComfyUI has of a workflow's model files at this moment, by file ID. */
export const locateFiles = (client: ComfyClient, draft: WorkflowDraft, known: KnownFiles): Effect.Effect<ReadonlyMap<string, LocatedFile>, ComfyError> =>
  Effect.forEach(draft.files, file => Effect.gen(function* () {
    const listed = file._tag === "Listed" ? known(file.model, file.size) : Option.none()
    const filename = Option.match(listed, { onSome: ({ filename }) => filename, onNone: () => file._tag === "LocalOnly" ? file.filename : file.model })
    const loader = Option.match(listed, { onSome: ({ loader }) => loader, onNone: () => draft.graph[file.at.node]?.class_type ?? "" })
    const node = yield* client.nodeInfo(loader)
    const choices = Option.flatMap(node, node => Option.fromNullable(inputSpecs(node, {}).get(file.at.input)?.limits.options))
    return [file.id, { filename, loadable: Option.isSome(node), installed: Option.flatMap(choices, options => installedName(Array.isArray(options) ? options : [], filename)) }] as const
  }), { concurrency: 4 }).pipe(Effect.map(entries => new Map(entries)))

/** A file Magnitude downloaded, as it was then. */
const Downloaded = Schema.Struct({ ...ModelSizeRef.fields, path: Schema.String, bytes: Schema.Number, sha256: Schema.String, modifiedAt: Schema.Number })
type Downloaded = typeof Downloaded.Type

type Transfer = Extract<ModelFileState, { _tag: "Downloading" | "Failed" }>

export interface ModelFiles {
  /** Every model file of a workflow and its state, now and whenever either changes. */
  readonly watch: <E>(draft: Effect.Effect<WorkflowDraft, E>) => Stream.Stream<ReadonlyArray<ModelFile>, E>
  /** Looks again now, rather than within a few seconds. */
  readonly refresh: Effect.Effect<void>
  /** Starts or continues a download. Does nothing when ComfyUI has the file. */
  readonly download: (ref: ModelSizeRef) => Effect.Effect<void, ModelFileRefused | ImageStorageFailed>
  /** Stops a download, keeping what has arrived. */
  readonly cancel: (ref: ModelSizeRef) => Effect.Effect<void>
  readonly downloaded: Effect.Effect<ReadonlyArray<Omit<DownloadedModel, "usedBy">>, ImageStorageFailed>
  /** Deletes a file Magnitude downloaded and nobody changed since. */
  readonly remove: (ref: ModelSizeRef) => Effect.Effect<void, ModelFileRefused | ImageStorageFailed>
}

const sameFiles = Schema.equivalence(Schema.Array(ModelFile))
const keyOf = ({ model, size }: ModelSizeRef) => `${model}/${size}`
const failureOf = ({ phase }: ArtifactDownloadError): DownloadFailure => phase === "integrity" ? "Corrupt" : phase === "filesystem" ? "Disk" : "Network"

export const makeModelFiles = (options: {
  /** Where the record of downloads is kept. */
  readonly directory: string
  readonly connection: ComfyConnection
  readonly catalog: ReadonlyArray<CatalogModel>
  readonly onChange?: Effect.Effect<void>
  readonly hub?: string
  readonly freeBytes?: (folder: string) => Effect.Effect<number>
  readonly policy?: Partial<ArtifactDownloadPolicy>
}): Effect.Effect<ModelFiles, never, FileSystem.FileSystem | Path.Path | HttpClient.HttpClient | Scope.Scope> => Effect.gen(function* () {
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path | HttpClient.HttpClient>()
  const scope = yield* Effect.scope
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const known = filesOf(options.catalog)
  const recordFile = path.join(options.directory, "downloads.json")
  const transfers = yield* SubscriptionRef.make<ReadonlyMap<string, Transfer>>(new Map())
  const fibers = yield* Ref.make<ReadonlyMap<string, Fiber.RuntimeFiber<void>>>(new Map())
  const pokes = yield* PubSub.sliding<void>(1)
  const starting = yield* Effect.makeSemaphore(1)
  const recording = yield* Effect.makeSemaphore(1)

  const poke = PubSub.publish(pokes, undefined).pipe(Effect.zipRight(options.onChange ?? Effect.void))
  const refuse = (reason: ModelFileRefused["reason"]) => new ModelFileRefused({ reason })
  const storageFailed = (error: { readonly message: string }) => new ImageStorageFailed({ message: `Couldn’t use the record of downloaded models: ${error.message}` })
  const without = <T>(map: ReadonlyMap<string, T>, key: string) => new Map([...map].filter(([other]) => other !== key))
  const show = (key: string, transfer: Option.Option<Transfer>) =>
    SubscriptionRef.update(transfers, map => Option.match(transfer, { onNone: () => without(map, key), onSome: value => new Map(map).set(key, value) }))

  const records = fs.exists(recordFile).pipe(
    Effect.flatMap(exists => exists ? fs.readFileString(recordFile).pipe(Effect.flatMap(Schema.decode(Schema.parseJson(Schema.Array(Downloaded))))) : Effect.succeed([])),
    Effect.mapError(storageFailed),
  )
  const updateRecords = (change: (records: ReadonlyArray<Downloaded>) => ReadonlyArray<Downloaded>) => records.pipe(
    Effect.flatMap(current => Schema.encode(Schema.parseJson(Schema.Array(Downloaded)))(change(current))),
    Effect.flatMap(text => writeFileAtomic(recordFile, text)),
    Effect.mapError(storageFailed), Effect.provide(context), recording.withPermits(1),
  )
  const stat = (file: string) => fs.stat(file).pipe(Effect.option, Effect.map(Option.filter(({ type }) => type === "File")))
  const modifiedAt = (info: FileSystem.File.Info) => Option.match(info.mtime, { onNone: () => 0, onSome: time => time.getTime() })
  /** The recorded files still on disk as they were downloaded. */
  const present = Effect.flatMap(records, Effect.filter(({ path, bytes, modifiedAt: then }) =>
    Effect.map(stat(path), Option.exists(info => Number(info.size) === bytes && modifiedAt(info) === then))))

  const foldersFor = (kind: string) => Effect.map(options.connection.folders, all => all.find(({ name }) => name === kind)?.folders ?? [])
  /** Where a model's file goes: ComfyUI's own folder for its kind, inside the models folder. */
  const destinationFolder = (model: CatalogModel, modelsFolder: string) => Effect.gen(function* () {
    const usual = path.join(modelsFolder, model.kind)
    if ((yield* options.connection.folders).length === 0) return usual
    const inside = (yield* foldersFor(model.kind)).filter(folder => !path.relative(modelsFolder, folder).startsWith("..") && !path.isAbsolute(path.relative(modelsFolder, folder)))
    const folder = inside.find(folder => path.resolve(folder) === path.resolve(usual)) ?? inside[0]
    return folder ?? (yield* refuse({ _tag: "FolderNotSearched", path: modelsFolder }))
  })
  /** ComfyUI searches hidden folders too, so nothing in here may be named like a model file. */
  const stagingFolder = (folder: string) => path.join(folder, ".magnitude-downloads")
  const keptBytes = (folder: string, { sha256 }: ModelSize) => Effect.gen(function* () {
    const partial = path.join(stagingFolder(folder), partialDirectoryName(sha256))
    const parts = yield* fs.readDirectory(partial).pipe(Effect.orElseSucceed(() => []))
    const sizes = yield* Effect.forEach(parts, part => Effect.map(stat(path.join(partial, part)), Option.match({ onNone: () => 0, onSome: ({ size }) => Number(size) })))
    return sizes.reduce((total, size) => total + size, 0)
  })

  const stateOf = (draft: WorkflowDraft): Effect.Effect<ReadonlyArray<ModelFile>> => Effect.gen(function* () {
    const connected = yield* options.connection.client
    const located = Option.isNone(connected) ? Option.none() : yield* locateFiles(connected.value, draft, known).pipe(Effect.option)
    const recommended = recommendedFor(draft, Option.map(yield* options.connection.gpu, ({ vramBytes }) => vramBytes), options.catalog)
    const ours = yield* present.pipe(Effect.orElseSucceed(() => []))
    const folder = yield* options.connection.modelsFolder
    return yield* Effect.forEach(draft.files, file => Effect.gen(function* () {
      const listed = file._tag === "Listed" ? findSize(file.model, file.size, options.catalog) : Option.none()
      const filename = file._tag === "LocalOnly" ? file.filename : Option.match(listed, { onNone: () => file.model, onSome: ({ size }) => fileNameOf(size) })
      const state: ModelFileState = yield* Effect.gen(function* () {
        if (Option.isNone(located)) return { _tag: "Unknown" } satisfies ModelFileState
        const found = located.value.get(file.id)!
        if (Option.isSome(found.installed)) {
          if (Option.isNone(listed)) return { _tag: "Ready", downloadedHere: false, differentVersion: false } satisfies ModelFileState
          const { model, size } = listed.value
          const paths = (yield* foldersFor(model.kind)).map(folder => path.join(folder, Option.getOrThrow(found.installed)))
          const lengths = (yield* Effect.forEach(paths, stat)).flatMap(Option.toArray).map(info => Number(info.size))
          return { _tag: "Ready", downloadedHere: ours.some(record => paths.includes(record.path)), differentVersion: lengths[0] !== undefined && lengths[0] !== size.bytes } satisfies ModelFileState
        }
        if (Option.isNone(listed)) return { _tag: "NotAvailable" } satisfies ModelFileState
        if (!found.loadable) return { _tag: "NeedsAddOn" } satisfies ModelFileState
        const { model, size } = listed.value
        const at = Option.isNone(folder) ? Option.none() : yield* destinationFolder(model, folder.value.path).pipe(Effect.option)
        return { _tag: "Missing", keptBytes: Option.isNone(at) ? 0 : yield* keptBytes(at.value, size) } satisfies ModelFileState
      })
      return {
        id: file.id, filename, state,
        listed: Option.map(listed, ({ model, size }) => ({ model: model.id, size: size.id, recommended: recommended.get(model.id) ?? size.id })),
      } satisfies ModelFile
    }))
  })

  const hashOf = (file: string) => Effect.gen(function* () {
    const digest = createHash("sha256")
    yield* fs.stream(file).pipe(Stream.runForEach(chunk => Effect.sync(() => digest.update(chunk))))
    return digest.digest("hex")
  })

  /** Gives a finished download its name without ever replacing a file that has it. Returns whether it was free. */
  const place = (from: string, to: string) => fs.link(from, to).pipe(
    Effect.as(true),
    Effect.catchAll(error => Effect.flatMap(fs.exists(to), exists =>
      exists ? Effect.succeed(false)
      // Some file systems have no links.
      : Effect.logDebug(`Moving the download instead of linking it: ${error.message}`).pipe(Effect.zipRight(fs.rename(from, to)), Effect.as(true)))),
  )

  const transfer = (ref: ModelSizeRef, size: ModelSize, folder: string) => {
    const key = keyOf(ref)
    const staging = stagingFolder(folder)
    const complete = path.join(staging, `${size.sha256}.complete`)
    const destination = path.join(folder, fileNameOf(size))
    return Effect.gen(function* () {
      if (Option.isNone(yield* stat(complete))) {
        yield* downloadArtifact({
          url: `${options.hub ?? "https://huggingface.co"}/${size.repository}/resolve/${size.revision}/${size.path}`,
          destination: complete, bytes: size.bytes, sha256: size.sha256,
          strategy: { _tag: "Segmented", concurrency: 4, chunkBytes: CHUNK_BYTES, fallbackToSequential: true },
          policy: { ...downloadPolicy, ...options.policy },
          onProgress: Option.some(({ acceptedBytes }) => show(key, Option.some({ _tag: "Downloading", receivedBytes: acceptedBytes, totalBytes: size.bytes }))),
          onVerificationProgress: Option.none(),
        })
      }
      // ComfyUI may run as another user.
      yield* fs.chmod(complete, 0o644).pipe(Effect.ignore)
      const placed = yield* place(complete, destination)
      yield* fs.remove(complete, { force: true })
      const info = yield* stat(destination)
      if (placed && Option.isSome(info)) {
        const record: Downloaded = { ...ref, path: destination, bytes: size.bytes, sha256: size.sha256, modifiedAt: modifiedAt(info.value) }
        yield* updateRecords(records => [...records.filter(({ path }) => path !== destination), record])
      }
      yield* show(key, Option.none())
    }).pipe(
      Effect.catchAll(error => Effect.logWarning(`Couldn’t download ${fileNameOf(size)}: ${error.message}`).pipe(
        Effect.zipRight(show(key, Option.some({ _tag: "Failed", reason: error._tag === "ArtifactDownloadError" ? failureOf(error) : "Disk" }))))),
      Effect.onInterrupt(() => show(key, Option.none())),
      // Removes the hidden folder once nothing is left in it.
      Effect.ensuring(fs.readDirectory(staging).pipe(Effect.flatMap(left => left.length === 0 ? fs.remove(staging, { recursive: true }) : Effect.void), Effect.ignore)),
      Effect.ensuring(Ref.update(fibers, map => without(map, key)).pipe(Effect.zipRight(poke))),
      Effect.provide(context),
    )
  }

  return {
    refresh: poke,
    watch: draft => Stream.unwrapScoped(Effect.gen(function* () {
      const poked = yield* Stream.fromPubSub(pokes, { scoped: true })
      // Files also come and go without Magnitude.
      const files = Stream.merge(poked, Stream.tick("5 seconds")).pipe(Stream.mapEffect(() => Effect.flatMap(draft, stateOf)))
      return Stream.zipLatestWith(files, transfers.changes.pipe(Stream.throttle({ cost: () => 1, units: 1, duration: "200 millis", strategy: "shape" })), (files, transfers) =>
        files.map((file): ModelFile => {
          const transfer = file.state._tag === "Ready" ? undefined : Option.getOrUndefined(Option.map(file.listed, ref => transfers.get(keyOf(ref))))
          return transfer === undefined ? file : { ...file, state: transfer }
        })).pipe(Stream.changesWith(sameFiles))
    })),
    download: ref => Effect.gen(function* () {
      const listed = findSize(ref.model, ref.size, options.catalog)
      if (Option.isNone(listed)) return yield* refuse({ _tag: "NotListed" })
      const { model, size } = listed.value
      const state = yield* options.connection.state
      const client = yield* options.connection.client
      if (state._tag === "NotConnected" || Option.isNone(client)) return yield* refuse({ _tag: "NotConnected" })
      if (!state.isLocal) return yield* refuse({ _tag: "RemoteComfyUI" })
      if (Option.isNone(state.modelsFolder)) return yield* refuse({ _tag: "NoModelsFolder" })
      if ((yield* Ref.get(fibers)).has(keyOf(ref))) return
      const searched = yield* foldersFor(model.kind)
      const names = yield* Effect.forEach(searched, folder => fs.readDirectory(folder, { recursive: true }).pipe(Effect.orElseSucceed(() => [])))
      if (Option.isSome(installedName(names.flat(), fileNameOf(size)))) return yield* poke

      const folder = yield* destinationFolder(model, state.modelsFolder.value.path)
      const cannotWrite = () => refuse({ _tag: "CannotWrite", path: folder })
      yield* fs.makeDirectory(folder, { recursive: true }).pipe(Effect.zipRight(fs.access(folder, { writable: true })), Effect.mapError(cannotWrite))
      const neededBytes = size.bytes - (yield* keptBytes(folder, size)) + CHUNK_BYTES
      const freeBytes = yield* options.freeBytes?.(folder) ?? Effect.tryPromise({ try: () => statfs(folder), catch: cannotWrite }).pipe(Effect.map(({ bavail, bsize }) => bavail * bsize))
      if (freeBytes < neededBytes) return yield* refuse({ _tag: "NotEnoughSpace", neededBytes, freeBytes })

      yield* show(keyOf(ref), Option.some({ _tag: "Downloading", receivedBytes: 0, totalBytes: size.bytes }))
      const fiber = yield* Effect.forkIn(Effect.yieldNow().pipe(Effect.zipRight(transfer(ref, size, folder))), scope)
      yield* Ref.update(fibers, map => new Map(map).set(keyOf(ref), fiber))
    }).pipe(starting.withPermits(1)),
    cancel: ref => Effect.flatMap(Ref.get(fibers), map => {
      const fiber = map.get(keyOf(ref))
      // A failed download has no fiber, only its message.
      return fiber === undefined ? show(keyOf(ref), Option.none()) : Effect.asVoid(Fiber.interrupt(fiber))
    }),
    downloaded: Effect.map(present, records => records.flatMap(({ model, size, path, bytes }) =>
      Option.toArray(Option.map(findSize(model, size, options.catalog), found => ({ model, size, path, bytes, name: found.model.name, label: found.size.label }))))),
    remove: ref => Effect.gen(function* () {
      const record = (yield* records).find(({ model, size }) => model === ref.model && size === ref.size)
      if (record === undefined) return yield* refuse({ _tag: "NotOurs" })
      const info = yield* stat(record.path)
      if (Option.isSome(info)) {
        const cannotWrite = () => refuse({ _tag: "CannotWrite", path: record.path })
        // Copying or restoring a file changes its time but not its content.
        const unchanged = Number(info.value.size) === record.bytes
          && (modifiedAt(info.value) === record.modifiedAt || (yield* hashOf(record.path).pipe(Effect.mapError(cannotWrite))) === record.sha256)
        if (!unchanged) return yield* refuse({ _tag: "NotOurs" })
        yield* fs.remove(record.path).pipe(Effect.mapError(cannotWrite))
      }
      yield* updateRecords(records => records.filter(({ path }) => path !== record.path))
      yield* poke
    }),
  }
})
