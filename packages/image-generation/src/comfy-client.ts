import { HttpBody, HttpClient, HttpClientRequest, type HttpClientResponse } from "@effect/platform"
import { type ApiGraph, type ComfyError, ComfyRejected, ComfyTimedOut, ComfyUnreachable, NotComfyUI } from "@magnitudedev/acn-protocol"
import { type Duration, Effect, Option, Schema, Stream } from "effect"

const SystemStats = Schema.Struct({
  system: Schema.Struct({ comfyui_version: Schema.String, os: Schema.String }),
  devices: Schema.Array(Schema.Struct({ name: Schema.String, type: Schema.String, vram_total: Schema.Number, vram_free: Schema.Number })),
})
export type SystemStats = typeof SystemStats.Type

const Inputs = Schema.Record({ key: Schema.String, value: Schema.Unknown })

/** How ComfyUI describes one kind of node. An input is `[type or choices, limits]`, kept as sent. */
export const NodeDescription = Schema.Struct({
  input: Schema.Struct({
    required: Schema.optionalWith(Inputs, { default: () => ({}) }),
    optional: Schema.optionalWith(Inputs, { default: () => ({}) }),
  }),
  output: Schema.Array(Schema.Unknown),
  output_node: Schema.optionalWith(Schema.Boolean, { nullable: true, default: () => false }),
  /** Whether the node calls a paid cloud service. */
  api_node: Schema.optionalWith(Schema.Boolean, { nullable: true, default: () => false }),
  display_name: Schema.optionalWith(Schema.String, { nullable: true, default: () => "" }),
  description: Schema.optionalWith(Schema.String, { nullable: true, default: () => "" }),
})
export type NodeDescription = typeof NodeDescription.Type
export const NodeDescriptions = Schema.Record({ key: Schema.String, value: NodeDescription })
export type NodeDescriptions = typeof NodeDescriptions.Type
const AnyDescriptions = Schema.Record({ key: Schema.String, value: Schema.Unknown })
/** An add-on can describe its nodes in ways ComfyUI allows and Magnitude can't read. Those count as missing. */
const readable = (nodes: typeof AnyDescriptions.Type): NodeDescriptions =>
  Object.fromEntries(Object.entries(nodes).flatMap(([name, node]) => Option.toArray(Option.map(Schema.decodeUnknownOption(NodeDescription)(node), description => [name, description] as const))))

const ModelFolder = Schema.Struct({ name: Schema.String, folders: Schema.Array(Schema.String) })
export type ModelFolder = typeof ModelFolder.Type

export const ComfyFile = Schema.Struct({ filename: Schema.String, subfolder: Schema.String, type: Schema.String })
export type ComfyFile = typeof ComfyFile.Type

const HistoryEntry = Schema.Struct({
  outputs: Schema.Record({ key: Schema.String, value: Schema.Struct({ images: Schema.optionalWith(Schema.Array(ComfyFile), { default: () => [] }) }) }),
  status: Schema.Struct({ status_str: Schema.String, messages: Schema.Array(Schema.Tuple(Schema.String, Schema.Unknown)) }),
})
const ExecutionError = Schema.Struct({ exception_type: Schema.String, exception_message: Schema.String, node_type: Schema.String })

/** How a run ended. */
export type RunOutcome =
  | { readonly _tag: "Succeeded"; readonly images: ReadonlyArray<ComfyFile & { /** The node that made it. */ readonly node: string }> }
  | { readonly _tag: "Failed"; readonly exceptionType: string; readonly message: string }

const Rejection = Schema.Struct({
  error: Schema.Struct({ message: Schema.String }),
  node_errors: Schema.optionalWith(Schema.Union(
    Schema.Record({ key: Schema.String, value: Schema.Struct({ errors: Schema.Array(Schema.Struct({ message: Schema.String, details: Schema.String })) }) }),
    // ComfyUI sends an empty list when no node is at fault.
    Schema.Array(Schema.Unknown),
  ), { default: () => ({}) }),
})

/** `finishedNodes` counts nodes done so far; `runningFraction` is how far the current one is. */
export interface RunProgress { readonly finishedNodes: number; readonly runningFraction: number }

const SocketMessage = Schema.parseJson(Schema.Union(
  Schema.Struct({ type: Schema.Literal("progress_state"), data: Schema.Struct({
    prompt_id: Schema.String,
    nodes: Schema.Record({ key: Schema.String, value: Schema.Struct({ value: Schema.Number, max: Schema.Number, state: Schema.String }) }),
  }) }),
  Schema.Struct({ type: Schema.Literal("executing"), data: Schema.Struct({ prompt_id: Schema.String, node: Schema.NullOr(Schema.String) }) }),
))

const QueueState = Schema.Struct({ queue_running: Schema.Array(Schema.Array(Schema.Unknown)), queue_pending: Schema.Array(Schema.Array(Schema.Unknown)) })

/** The folder inside ComfyUI's temporary folder that holds the pictures Magnitude sends. */
const PICTURE_FOLDER = "magnitude"

export interface ComfyClient {
  readonly address: string
  readonly systemStats: Effect.Effect<SystemStats, ComfyError>
  readonly objectInfo: Effect.Effect<NodeDescriptions, ComfyError>
  /** One kind of node as it is now, with the model files ComfyUI finds at this moment. */
  readonly nodeInfo: (classType: string) => Effect.Effect<Option.Option<NodeDescription>, ComfyError>
  /** The folders searched for each kind of model; none when this ComfyUI doesn't report them. */
  readonly modelFolders: Effect.Effect<Option.Option<ReadonlyArray<ModelFolder>>, ComfyError>
  readonly models: (kind: string) => Effect.Effect<ReadonlyArray<string>, ComfyError>
  readonly submit: (promptId: string, graph: ApiGraph) => Effect.Effect<void, ComfyError>
  /** Ends when the run does. */
  readonly progress: (promptId: string) => Stream.Stream<RunProgress, ComfyError>
  /** None while the run is waiting or running, and for a run this ComfyUI doesn't know. */
  readonly history: (promptId: string) => Effect.Effect<Option.Option<RunOutcome>, ComfyError>
  /** None when ComfyUI doesn't have the file any more. */
  readonly view: (file: ComfyFile) => Effect.Effect<Option.Option<Uint8Array>, ComfyError>
  /** Puts a picture in ComfyUI's temporary folder, which ComfyUI empties when it starts, and gives the name a graph uses for it. */
  readonly uploadImage: (name: string, bytes: Uint8Array) => Effect.Effect<string, ComfyError>
  readonly cancel: (promptId: string) => Effect.Effect<boolean, ComfyError>
  /** Every waiting or running job's ID, the user's own included. */
  readonly queue: Effect.Effect<ReadonlyArray<string>, ComfyError>
  readonly free: Effect.Effect<void, ComfyError>
}

/** The only code that calls ComfyUI. */
export const makeComfyClient = (
  address: string,
  options: { readonly timeout?: Duration.DurationInput } = {},
): Effect.Effect<ComfyClient, never, HttpClient.HttpClient> => Effect.map(HttpClient.HttpClient, (http) => {
  const notComfy = () => new NotComfyUI({ address })
  const unreachable = () => new ComfyUnreachable({ address })

  /** Runs a request and reads its reply within the time limit. */
  const call = <A>(
    request: HttpClientRequest.HttpClientRequest,
    read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, ComfyError>,
  ): Effect.Effect<A, ComfyError> => http.execute(request).pipe(
    Effect.mapError(unreachable),
    Effect.flatMap(read),
    Effect.scoped,
    Effect.timeoutFail({ duration: options.timeout ?? "30 seconds", onTimeout: () => new ComfyTimedOut({ address }) }),
  )
  const decoded = <A, I>(schema: Schema.Schema<A, I>) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<A, ComfyError> =>
    response.status === 200
      ? response.json.pipe(Effect.flatMap(Schema.decodeUnknown(schema)), Effect.mapError(notComfy))
      : Effect.fail(notComfy())
  const get = <A, I>(path: string, schema: Schema.Schema<A, I>) => call(HttpClientRequest.get(`${address}${path}`), decoded(schema))
  const post = (path: string, body: unknown) => HttpClientRequest.post(`${address}${path}`).pipe(HttpClientRequest.bodyUnsafeJson(body))

  const rejected = (response: HttpClientResponse.HttpClientResponse) => response.json.pipe(
    Effect.flatMap(Schema.decodeUnknown(Rejection)),
    Effect.mapError(notComfy),
    Effect.flatMap(({ error, node_errors }) => Effect.fail(new ComfyRejected({
      message: error.message,
      nodeErrors: Object.fromEntries(Object.entries(node_errors as Record<string, { errors: ReadonlyArray<{ message: string; details: string }> }>)
        .map(([node, { errors }]) => [node, errors.map(({ message, details }) => details === "" ? message : `${message}: ${details}`)])),
    }))),
  )

  return {
    address,
    systemStats: get("/system_stats", SystemStats),
    objectInfo: get("/object_info", AnyDescriptions).pipe(Effect.map(readable)),
    nodeInfo: (classType) => get(`/object_info/${encodeURIComponent(classType)}`, AnyDescriptions).pipe(Effect.map(nodes => Option.fromNullable(readable(nodes)[classType]))),
    modelFolders: call(HttpClientRequest.get(`${address}/experiment/models`), response => response.status === 404
      ? Effect.succeed(Option.none())
      : decoded(Schema.Array(ModelFolder))(response).pipe(Effect.map(Option.some))),
    models: (kind) => call(HttpClientRequest.get(`${address}/models/${encodeURIComponent(kind)}`), response => response.status === 404
      ? Effect.succeed([])
      : decoded(Schema.Array(Schema.String))(response)),
    submit: (promptId, graph) => call(post("/prompt", { prompt_id: promptId, client_id: promptId, prompt: graph }), response =>
      response.status === 200 ? Effect.void : response.status === 400 ? rejected(response) : Effect.fail(notComfy())),
    progress: (promptId) => Stream.async<RunProgress, ComfyError>((emit) => {
      const socket = new WebSocket(`${address.replace(/^http/, "ws")}/ws?clientId=${encodeURIComponent(promptId)}`)
      socket.onmessage = ({ data }) => {
        // Binary messages are previews, and other text messages are about ComfyUI itself.
        const message = typeof data === "string" ? Schema.decodeUnknownOption(SocketMessage)(data) : Option.none()
        if (Option.isNone(message) || message.value.data.prompt_id !== promptId) return
        if (message.value.type === "executing") {
          if (message.value.data.node === null) void emit.end()
          return
        }
        const nodes = Object.values(message.value.data.nodes)
        const current = nodes.find(({ state }) => state === "running")
        void emit.single({
          finishedNodes: nodes.filter(({ state }) => state === "finished").length,
          runningFraction: current === undefined || current.max <= 0 ? 0 : Math.min(1, current.value / current.max),
        })
      }
      socket.onclose = () => { void emit.fail(unreachable()) }
      return Effect.sync(() => { socket.onclose = null; socket.onmessage = null; socket.close() })
    }),
    history: (promptId) => get(`/history/${encodeURIComponent(promptId)}`, Schema.Record({ key: Schema.String, value: HistoryEntry })).pipe(
      Effect.map((entries) => Option.map(Option.fromNullable(entries[promptId]), ({ outputs, status }): RunOutcome => {
        if (status.status_str === "success") return { _tag: "Succeeded", images: Object.entries(outputs).flatMap(([node, { images }]) => images.map(image => ({ node, ...image }))) }
        const error = Option.flatMap(
          Option.fromNullable(status.messages.find(([name]) => name === "execution_error")),
          ([, detail]) => Schema.decodeUnknownOption(ExecutionError)(detail),
        )
        return Option.match(error, {
          onNone: () => ({ _tag: "Failed", exceptionType: "", message: "" }),
          onSome: ({ exception_type, exception_message, node_type }) => ({ _tag: "Failed", exceptionType: exception_type, message: `${node_type}: ${exception_message}` }),
        })
      })),
    ),
    view: ({ filename, subfolder, type }) => call(HttpClientRequest.get(`${address}/view`).pipe(HttpClientRequest.setUrlParams({ filename, subfolder, type })), response =>
      response.status === 200
        ? response.arrayBuffer.pipe(Effect.map(buffer => Option.some(new Uint8Array(buffer))), Effect.mapError(unreachable))
        : response.status === 404 ? Effect.succeedNone
        : Effect.fail(notComfy())),
    uploadImage: (name, bytes) => {
      const form = new FormData()
      form.append("image", new File([new Uint8Array(bytes)], name))
      form.append("type", "temp")
      form.append("subfolder", PICTURE_FOLDER)
      // Without `overwrite`, ComfyUI picks a free name itself when this one is taken.
      return call(
        HttpClientRequest.post(`${address}/upload/image`).pipe(HttpClientRequest.setBody(HttpBody.formData(form))),
        decoded(Schema.Struct({ name: Schema.String, subfolder: Schema.String })),
      ).pipe(Effect.map(saved => `${saved.subfolder}/${saved.name} [temp]`))
    },
    cancel: (promptId) => call(post(`/api/jobs/${encodeURIComponent(promptId)}/cancel`, {}), decoded(Schema.Struct({ cancelled: Schema.Boolean }))).pipe(
      Effect.map(({ cancelled }) => cancelled)),
    queue: get("/queue", QueueState).pipe(Effect.map(({ queue_running, queue_pending }) =>
      [...queue_running, ...queue_pending].flatMap(([, id]) => typeof id === "string" ? [id] : []))),
    free: call(post("/free", { unload_models: true, free_memory: true }), response =>
      response.status === 200 ? Effect.void : Effect.fail(notComfy())),
  }
})
