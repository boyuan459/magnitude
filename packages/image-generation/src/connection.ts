import { FileSystem, Path } from "@effect/platform"
import type { HttpClient } from "@effect/platform"
import {
  ComfyConnectionState,
  type ComfyError,
  ComfyFolderUnusable,
  type ComfyGpu,
  type ComfyModelsFolder,
  DEFAULT_COMFY_ADDRESS,
  ImageStorageFailed,
  InvalidComfyAddress,
} from "@magnitudedev/acn-protocol"
import { writeFileAtomic } from "@magnitudedev/utils/atomic-file"
import { Effect, Either, Option, Ref, Schema } from "effect"
import { GGUF_LOADER } from "./catalog"
import { type ComfyClient, makeComfyClient, type ModelFolder, NodeDescriptions, type SystemStats } from "./comfy-client"

const SavedConnection = Schema.Struct({
  address: Schema.String,
  modelsFolder: Schema.optionalWith(Schema.String, { as: "Option", exact: true }),
  /** Graphics memory found last time, 0 without a card, so recommended sizes stay the same while ComfyUI is stopped. */
  gpuBytes: Schema.optionalWith(Schema.Number, { as: "Option", exact: true }),
})
type SavedConnection = typeof SavedConnection.Type

/** The address as Magnitude uses it: with a scheme and without a trailing slash. */
export const parseComfyAddress = (text: string): Either.Either<string, InvalidComfyAddress> => {
  const trimmed = text.trim()
  const invalid = () => new InvalidComfyAddress({ address: trimmed })
  return Either.try({ try: () => new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`), catch: invalid }).pipe(
    Either.filterOrLeft(url => (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "", invalid),
    Either.map(url => `${url.origin}${url.pathname.replace(/\/+$/, "")}`),
  )
}

const isLocalAddress = (address: string): boolean => {
  const { hostname } = new URL(address)
  return hostname === "localhost" || hostname === "[::1]" || /^127\./.test(hostname)
}

/** The card ComfyUI uses. It names one as `cuda:0 NVIDIA GeForce RTX 4080 SUPER : cudaMallocAsync`. */
const gpuOf = ({ devices }: SystemStats): Option.Option<ComfyGpu> => Option.fromNullable(devices[0]).pipe(
  Option.filter(({ type }) => type !== "cpu"),
  Option.map(({ name, vram_total }) => ({ name: name.replace(/^\S+:\d+ /, "").replace(/ : \S*$/, ""), vramBytes: vram_total })),
)

/** The folder holding ComfyUI's kinds of model: the parent of the first one named after its kind. */
const suggestFolder = (folders: ReadonlyArray<ModelFolder>): Option.Option<string> =>
  Option.fromNullable(folders.flatMap(({ name, folders }) => folders.flatMap((folder) => {
    const match = /^(.+)[\\/]([^\\/]+)[\\/]?$/.exec(folder)
    return match !== null && match[2] === name ? [match[1]!] : []
  }))[0])

/** What Magnitude learned from ComfyUI the last time it connected. */
interface Live {
  readonly client: ComfyClient
  readonly version: string
  readonly gpu: Option.Option<ComfyGpu>
  readonly folders: ReadonlyArray<ModelFolder>
}

export interface ComfyConnection {
  readonly state: Effect.Effect<ComfyConnectionState>
  readonly connect: (address: string) => Effect.Effect<ComfyConnectionState, InvalidComfyAddress | ImageStorageFailed>
  readonly reset: Effect.Effect<ComfyConnectionState, ImageStorageFailed>
  /** Checks the saved address again, unless nobody has connected yet. */
  readonly refresh: Effect.Effect<void>
  readonly setModelsFolder: (path: string) => Effect.Effect<void, ComfyFolderUnusable | ImageStorageFailed>
  readonly modelsFolder: Effect.Effect<Option.Option<ComfyModelsFolder>>
  /** Graphics memory found at the last connection, 0 without a card; none before the first. */
  readonly gpuBytes: Effect.Effect<Option.Option<number>>
  /** The client while connected. */
  readonly client: Effect.Effect<Option.Option<ComfyClient>>
  /** The folders ComfyUI searches for each kind, while connected. */
  readonly folders: Effect.Effect<ReadonlyArray<ModelFolder>>
  /** The latest node descriptions, kept while ComfyUI is stopped; none before the first connection. */
  readonly nodes: Effect.Effect<Option.Option<NodeDescriptions>>
}

const sameState = Schema.equivalence(ComfyConnectionState)

type Status =
  | { readonly _tag: "Down"; readonly reason: Extract<ComfyConnectionState, { _tag: "NotConnected" }>["reason"] }
  | ({ readonly _tag: "Up" } & Live)

export const makeComfyConnection = (options: {
  /** Where the address, folder and node descriptions are saved. */
  readonly directory: string
  readonly onChange: Effect.Effect<void>
}): Effect.Effect<ComfyConnection, ImageStorageFailed, FileSystem.FileSystem | Path.Path | HttpClient.HttpClient> => Effect.gen(function* () {
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path | HttpClient.HttpClient>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const connectionFile = path.join(options.directory, "connection.json")
  const nodesFile = path.join(options.directory, "nodes.json")

  const read = <A, I>(file: string, schema: Schema.Schema<A, I>) => fs.exists(file).pipe(
    Effect.flatMap(exists => exists
      ? fs.readFileString(file).pipe(Effect.flatMap(Schema.decode(Schema.parseJson(schema))), Effect.map(Option.some))
      : Effect.succeed(Option.none<A>())),
    Effect.mapError(error => new ImageStorageFailed({ message: `Couldn’t read ${file}: ${error.message}` })),
  )
  const write = <A, I>(file: string, schema: Schema.Schema<A, I>, value: A) => Schema.encode(Schema.parseJson(schema))(value).pipe(
    Effect.flatMap(text => writeFileAtomic(file, text)),
    Effect.mapError(error => new ImageStorageFailed({ message: `Couldn’t save ${file}: ${error.message}` })),
    Effect.provide(context),
  )

  const saved = yield* Ref.make(yield* read(connectionFile, SavedConnection))
  // Descriptions come back with the next connection, so an unreadable copy is only a missing one.
  const nodes = yield* Ref.make(yield* read(nodesFile, NodeDescriptions).pipe(Effect.orElseSucceed(() => Option.none<NodeDescriptions>())))
  const status = yield* Ref.make<Status>({ _tag: "Down", reason: Option.isSome(yield* Ref.get(saved)) ? "ComfyUnreachable" : "NeverConnected" })
  const lock = yield* Effect.makeSemaphore(1)

  const address = Effect.map(Ref.get(saved), Option.match({ onNone: () => DEFAULT_COMFY_ADDRESS, onSome: value => value.address }))
  const folders = Effect.map(Ref.get(status), current => current._tag === "Up" ? current.folders : [])
  const modelsFolder = Effect.gen(function* () {
    const chosen = Option.flatMap(yield* Ref.get(saved), value => value.modelsFolder)
    if (Option.isSome(chosen)) return Option.some<ComfyModelsFolder>({ path: chosen.value, confirmed: true })
    return Option.map(suggestFolder(yield* folders), (folder): ComfyModelsFolder => ({ path: folder, confirmed: false }))
  })
  const state = Effect.gen(function* () {
    const current = yield* Ref.get(status)
    const at = yield* address
    if (current._tag === "Down") return { _tag: "NotConnected", address: at, reason: current.reason } satisfies ComfyConnectionState
    return {
      _tag: "Connected",
      address: at,
      version: current.version,
      gpu: current.gpu,
      isLocal: isLocalAddress(at),
      hasGguf: Option.exists(yield* Ref.get(nodes), known => GGUF_LOADER in known),
      modelsFolder: yield* modelsFolder,
    } satisfies ComfyConnectionState
  })

  const announcing = <A, E>(change: Effect.Effect<A, E>) => Effect.gen(function* () {
    const before = [yield* state, yield* Ref.get(nodes)] as const
    const result = yield* change
    // Newly read descriptions decide anew which workflows can run.
    if (!sameState(before[0], yield* state) || before[1] !== (yield* Ref.get(nodes))) yield* options.onChange
    return result
  }).pipe(lock.withPermits(1))

  const save = (value: Option.Option<SavedConnection>) => Option.match(value, {
    onNone: () => fs.remove(connectionFile, { force: true }).pipe(Effect.mapError(error => new ImageStorageFailed({ message: error.message }))),
    onSome: connection => write(connectionFile, SavedConnection, connection),
  }).pipe(Effect.zipRight(Ref.set(saved, value)))

  const probe = (at: string): Effect.Effect<Status> => Effect.gen(function* () {
    const client = yield* makeComfyClient(at).pipe(Effect.provide(context))
    const stats = yield* client.systemStats
    const current = yield* Ref.get(status)
    // While ComfyUI stays up, its nodes and folders stay the same: both are read when it starts.
    if (current._tag === "Up" && current.client.address === at) return current
    const [described, found] = yield* Effect.all([client.objectInfo, client.modelFolders], { concurrency: 2 })
    yield* Ref.set(nodes, Option.some(described))
    yield* write(nodesFile, NodeDescriptions, described).pipe(Effect.catchAll(error => Effect.logWarning(error.message)))
    const gpu = gpuOf(stats)
    yield* Effect.flatMap(Ref.get(saved), Option.match({ onNone: () => Effect.void, onSome: connection => save(Option.some({ ...connection, gpuBytes: Option.some(Option.match(gpu, { onNone: () => 0, onSome: ({ vramBytes }) => vramBytes })) })) })).pipe(
      Effect.catchAll(error => Effect.logWarning(error.message)))
    return { _tag: "Up", client, version: stats.system.comfyui_version, gpu, folders: Option.getOrElse(found, () => []) } satisfies Status
  }).pipe(Effect.catchAll((error: ComfyError) => Effect.succeed<Status>({
    _tag: "Down",
    reason: error._tag === "ComfyRejected" ? "NotComfyUI" : error._tag,
  })))

  return {
    state,
    folders,
    modelsFolder,
    nodes: Ref.get(nodes),
    gpuBytes: Effect.map(Ref.get(saved), Option.flatMap(({ gpuBytes }) => gpuBytes)),
    client: Effect.map(Ref.get(status), current => current._tag === "Up" ? Option.some(current.client) : Option.none()),
    connect: (text) => Effect.flatMap(parseComfyAddress(text), at => announcing(Effect.gen(function* () {
      const previous = yield* Ref.get(saved)
      // A models folder belongs to the ComfyUI it was chosen for.
      const folder = Option.flatMap(previous, value => value.address === at ? value.modelsFolder : Option.none())
      yield* save(Option.some({ address: at, modelsFolder: folder, gpuBytes: Option.none() }))
      // Connect always reads everything again, so it also picks up an add-on installed since.
      yield* Ref.set(status, { _tag: "Down", reason: "ComfyUnreachable" })
      yield* Ref.set(status, yield* probe(at))
      return yield* state
    }))),
    reset: announcing(save(Option.none()).pipe(Effect.zipRight(Ref.set(status, { _tag: "Down", reason: "NeverConnected" })), Effect.zipRight(state))),
    refresh: announcing(Effect.gen(function* () {
      const connection = yield* Ref.get(saved)
      if (Option.isSome(connection)) yield* Ref.set(status, yield* probe(connection.value.address))
    })),
    setModelsFolder: (folder) => announcing(Effect.gen(function* () {
      const info = yield* fs.stat(folder).pipe(Effect.option)
      if (Option.isNone(info) || info.value.type !== "Directory") return yield* new ComfyFolderUnusable({ path: folder, reason: "NotFound" })
      yield* fs.access(folder, { writable: true }).pipe(Effect.mapError(() => new ComfyFolderUnusable({ path: folder, reason: "NotWritable" })))
      yield* save(Option.some({ address: yield* address, modelsFolder: Option.some(folder), gpuBytes: Option.flatMap(yield* Ref.get(saved), ({ gpuBytes }) => gpuBytes) }))
    })),
  }
})
