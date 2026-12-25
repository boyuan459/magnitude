import { Context, Deferred, Duration, Effect, Exit, Layer, Option, Ref, Schema, Scope } from "effect"
import { ImageConnection } from "./image-connection"
import { finishWithBody } from "./inference-activity"
import type { InferenceFetch } from "./inference-gateway"

/**
 * One line for the graphics card. Any number of chat requests share it, and an image has it alone. Turns come in the
 * order they were asked for, so chats held by an image go before the next one.
 */
export interface GpuGateApi {
  /** Waits for a chat model's turn, which lasts until the scope closes. */
  readonly chat: Effect.Effect<void, never, Scope.Scope>
  /** Waits for an image's turn, which lasts until the scope closes. */
  readonly image: Effect.Effect<void, never, Scope.Scope>
  /** Whether a chat model is loading or answering, or waits to. */
  readonly chatIsBusy: Effect.Effect<boolean>
}
export class GpuGate extends Context.Tag("@magnitudedev/acn/GpuGate")<GpuGate, GpuGateApi>() {}

interface Turn { readonly kind: "Chat" | "Image"; readonly come: Deferred.Deferred<void> }
interface Line {
  readonly holding: ReadonlyArray<Turn>
  readonly waiting: ReadonlyArray<Turn>
  /** Whether ComfyUI may still hold memory from an image. */
  readonly memory: "Free" | "Used" | "Freeing"
  readonly images: number
}

export const makeGpuGate = (options: {
  /** Asks ComfyUI to give its memory back. */
  readonly free: Effect.Effect<void>
  /** How long after the last image memory is freed when nobody chats. */
  readonly freeAfter?: Duration.DurationInput
  /** How long freeing may hold up a chat. */
  readonly freeWithin?: Duration.DurationInput
}): Effect.Effect<GpuGateApi, never, Scope.Scope> => Effect.gen(function* () {
  const scope = yield* Effect.scope
  const line = yield* Ref.make<Line>({ holding: [], waiting: [], memory: "Free", images: 0 })

  /** Turns end while a scope closes, where nothing can be interrupted unless it's allowed again. */
  const inBackground = (work: Effect.Effect<void>) => Effect.asVoid(Effect.forkIn(Effect.interruptible(work), scope))

  /** Gives the next in line their turn, if it has come. */
  const advance: Effect.Effect<void> = Effect.flatten(Ref.modify(line, (now): readonly [Effect.Effect<void>, Line] => {
    const [next, ...waiting] = now.waiting
    if (next === undefined || now.memory === "Freeing" || now.holding.some(({ kind }) => kind === "Image")) return [Effect.void, now]
    if (next.kind === "Image" && now.holding.length > 0) return [Effect.void, now]
    if (next.kind === "Chat" && now.memory === "Used") return [freeNow, { ...now, memory: "Freeing" }]
    return [
      Deferred.succeed(next.come, undefined).pipe(Effect.zipRight(advance)),
      { ...now, waiting, holding: [...now.holding, next], ...(next.kind === "Image" ? { memory: "Used" as const, images: now.images + 1 } : {}) },
    ]
  }))
  const freeNow = options.free.pipe(
    Effect.timeout(options.freeWithin ?? "10 seconds"),
    Effect.catchAllCause(cause => Effect.logWarning("ComfyUI didn’t free its memory", cause)),
    Effect.zipRight(Ref.update(line, now => ({ ...now, memory: "Free" as const }))),
    Effect.zipRight(Effect.suspend(() => advance)),
    inBackground,
  )
  /** Frees memory later, unless a chat or another image came first. */
  const freeLater = (images: number) => Effect.sleep(options.freeAfter ?? "2 minutes").pipe(
    Effect.zipRight(Ref.modify(line, (now): readonly [Effect.Effect<void>, Line] =>
      now.memory === "Used" && now.images === images ? [freeNow, { ...now, memory: "Freeing" }] : [Effect.void, now])),
    Effect.flatten, inBackground,
  )

  const leave = (turn: Turn) => Ref.modify(line, now => [
    now.holding.includes(turn) && turn.kind === "Image" ? Option.some(now.images) : Option.none(),
    { ...now, holding: now.holding.filter(other => other !== turn), waiting: now.waiting.filter(other => other !== turn) },
  ] as const).pipe(Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: freeLater })), Effect.zipRight(advance))
  const take = (kind: Turn["kind"]) => Effect.flatMap(Deferred.make<void>(), (come) => {
    const turn: Turn = { kind, come }
    // Leaving is certain before joining, so a request that's given up can't keep its place.
    return Effect.uninterruptibleMask(restore => Effect.addFinalizer(() => leave(turn)).pipe(
      Effect.zipRight(Ref.update(line, now => ({ ...now, waiting: [...now.waiting, turn] }))),
      Effect.zipRight(advance),
      Effect.zipRight(restore(Deferred.await(come))),
    ))
  })

  return {
    chat: take("Chat"),
    image: take("Image"),
    chatIsBusy: Effect.map(Ref.get(line), ({ holding, waiting }) => [...holding, ...waiting].some(({ kind }) => kind === "Chat")),
  }
})

export const GpuGateLive = Layer.scoped(GpuGate, Effect.gen(function* () {
  const connection = yield* ImageConnection
  return yield* makeGpuGate({
    free: Effect.gen(function* () {
      const client = yield* connection.client
      // The user may have work of their own there; chat then goes on beside it.
      if (Option.isNone(client) || (yield* client.value.queue).length > 0) return
      yield* client.value.free
      // ComfyUI answers first and unloads just after, so wait until its free memory stops changing.
      let before = Number.NaN
      for (;;) {
        yield* Effect.sleep("250 millis")
        const now = (yield* client.value.systemStats).devices.reduce((total, { vram_free }) => total + vram_free, 0)
        if (now === before) return
        before = now
      }
    }).pipe(Effect.catchAll(error => Effect.logDebug(`ComfyUI didn’t free its memory: ${error._tag}`))),
  })
}))

const enter = (gate: GpuGateApi, signal?: AbortSignal | null) => {
  const scope = Effect.runSync(Scope.make())
  const leave = () => { Effect.runFork(Scope.close(scope, Exit.void)) }
  return Effect.runPromise(Scope.extend(gate.chat, scope), signal ? { signal } : {}).then(() => leave, (error) => { leave(); signal?.throwIfAborted(); throw error })
}

/** Holds requests that need the local model until it's their turn. Lists of models and cloud requests pass at once. */
export const makeGatedFetch = (origin: URL, gate: GpuGateApi, target: InferenceFetch = fetch): InferenceFetch => async (input, init) => {
  const request = input instanceof Request ? input : undefined
  const url = new URL(request?.url ?? String(input))
  if (url.origin !== origin.origin || (init?.method ?? request?.method ?? "GET").toUpperCase() !== "POST") return target(input, init)
  const leave = await enter(gate, init?.signal ?? request?.signal)
  return target(input, init).then(response => finishWithBody(response, leave), (error) => { leave(); throw error })
}

const Frame = Schema.parseJson(Schema.Struct({ type: Schema.String }))
const typeOf = (message: string | Uint8Array) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(Frame)(typeof message === "string" ? message : new TextDecoder().decode(message)))?.type
const ENDED: ReadonlySet<string | undefined> = new Set(["response.completed", "response.incomplete", "response.failed", "error"])

/** Turns for the answers on one socket to the local model, which come one after another. */
export const makeSocketTurns = (gate: GpuGateApi) => {
  const turns: Scope.CloseableScope[] = []
  const end = Effect.suspend(() => { const turn = turns.shift(); return turn === undefined ? Effect.void : Scope.close(turn, Exit.void) })
  return {
    /** Waits until a message to the model may be sent. */
    sent: (message: string | Uint8Array) => typeOf(message) !== "response.create" ? Effect.void : Effect.flatMap(Scope.make(), (turn) => {
      turns.push(turn)
      return Scope.extend(gate.chat, turn)
    }),
    received: (message: string | Uint8Array) => ENDED.has(typeOf(message)) ? end : Effect.void,
    close: Effect.suspend(() => Effect.forEach(turns.splice(0), turn => Scope.close(turn, Exit.void), { discard: true })),
  }
}
