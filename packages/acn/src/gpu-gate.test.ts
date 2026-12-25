import { expect, test } from "vitest"
import { Effect, Exit, Fiber, Scope } from "effect"
import { makeGatedFetch, makeGpuGate, makeSocketTurns, type GpuGateApi } from "./gpu-gate"

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) => Effect.runPromise(Effect.scoped(effect).pipe(Effect.timeout("4 seconds")))
const settle = Effect.sleep("20 millis")
/** Something that takes the card, notes when it got it, and keeps it until told. */
const holder = (log: string[], name: string, turn: Effect.Effect<void, never, Scope.Scope>) => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const fiber = yield* Effect.fork(turn.pipe(Effect.zipRight(Effect.sync(() => { log.push(name) })), Scope.extend(scope)))
  yield* settle
  return { leave: Fiber.interrupt(fiber).pipe(Effect.zipRight(Scope.close(scope, Exit.void)), Effect.zipRight(settle)) }
})
const gate = (free: Effect.Effect<void> = Effect.void, options: { freeAfter?: string; freeWithin?: string } = {}) =>
  makeGpuGate({ free, freeAfter: (options.freeAfter ?? "1 minute") as "1 minute", freeWithin: (options.freeWithin ?? "1 second") as "1 second" })

test("chats share the card and never wait without an image", () => run(Effect.gen(function* () {
  const log: string[] = []
  const gpu = yield* gate(Effect.sync(() => { log.push("free") }))
  yield* holder(log, "a", gpu.chat)
  yield* holder(log, "b", gpu.chat)
  expect(log).toEqual(["a", "b"])
  expect(yield* gpu.chatIsBusy).toBe(true)
})))

test("chats held by an image go on in order once its memory is free, before the next image", () => run(Effect.gen(function* () {
  const log: string[] = []
  const gpu = yield* gate(Effect.sync(() => { log.push("free") }))
  const image = yield* holder(log, "image 1", gpu.image)
  const chat1 = yield* holder(log, "chat 1", gpu.chat)
  const chat2 = yield* holder(log, "chat 2", gpu.chat)
  yield* holder(log, "image 2", gpu.image)
  const late = yield* holder(log, "chat 3", gpu.chat)
  expect(log).toEqual(["image 1"])
  yield* image.leave
  expect(log).toEqual(["image 1", "free", "chat 1", "chat 2"])
  yield* chat1.leave
  expect(log).toHaveLength(4)
  yield* chat2.leave
  expect(log.slice(4)).toEqual(["image 2"])
  yield* late.leave
})))

test("a held chat that is cancelled leaves the line", () => run(Effect.gen(function* () {
  const log: string[] = []
  const gpu = yield* gate()
  const image = yield* holder(log, "image", gpu.image)
  const gone = yield* holder(log, "gone", gpu.chat)
  yield* holder(log, "chat", gpu.chat)
  yield* gone.leave
  yield* image.leave
  expect(log).toEqual(["image", "chat"])
})))

test("a waiting image that is cancelled lets the chats behind it go", () => run(Effect.gen(function* () {
  const log: string[] = []
  const gpu = yield* gate()
  yield* holder(log, "chat 1", gpu.chat)
  const image = yield* holder(log, "image", gpu.image)
  yield* holder(log, "chat 2", gpu.chat)
  expect(log).toEqual(["chat 1"])
  yield* image.leave
  expect(log).toEqual(["chat 1", "chat 2"])
})))

test.each([["hangs", Effect.never], ["dies", Effect.die(new Error("no"))]])("chat goes on when freeing memory %s", (_, free) => run(Effect.gen(function* () {
  const log: string[] = []
  const gpu = yield* gate(free, { freeWithin: "50 millis" })
  yield* (yield* holder(log, "image", gpu.image)).leave
  yield* holder(log, "chat", gpu.chat)
  yield* Effect.sleep("80 millis")
  expect(log).toEqual(["image", "chat"])
})))

test("memory is freed once after a while when nobody chats, and not between images close together", () => run(Effect.gen(function* () {
  const log: string[] = []
  const gpu = yield* gate(Effect.sync(() => { log.push("free") }), { freeAfter: "100 millis" })
  yield* (yield* holder(log, "image 1", gpu.image)).leave
  const second = yield* holder(log, "image 2", gpu.image)
  yield* Effect.sleep("150 millis")
  yield* second.leave
  expect(log).toEqual(["image 1", "image 2"])
  yield* Effect.sleep("150 millis")
  yield* holder(log, "chat", gpu.chat)
  expect(log).toEqual(["image 1", "image 2", "free", "chat"])
})))

const origin = new URL("http://engine.test")
const post = (gpu: GpuGateApi, target: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>) => makeGatedFetch(origin, gpu, target)

test("only requests that need the local model are held, until their answer ends", () => run(Effect.gen(function* () {
  const gpu = yield* gate()
  const seen: string[] = []
  const fetch = post(gpu, async (input) => { seen.push(String(input)); return new Response("ok", { status: 201, headers: { "x-from": "engine" } }) })
  const scope = yield* Scope.make()
  yield* gpu.image.pipe(Scope.extend(scope))
  yield* Effect.promise(() => fetch(new URL("/v1/models", origin)))
  yield* Effect.promise(() => fetch("http://cloud.test/v1/responses", { method: "POST" }))
  const held = fetch(new URL("/v1/chat/completions", origin), { method: "POST" })
  yield* settle
  expect(seen).toEqual(["http://engine.test/v1/models", "http://cloud.test/v1/responses"])
  yield* Scope.close(scope, Exit.void)
  const response = yield* Effect.promise(() => held)
  expect([response.status, response.headers.get("x-from")]).toEqual([201, "engine"])
  expect(yield* gpu.chatIsBusy).toBe(true)
  expect(yield* Effect.promise(() => response.text())).toBe("ok")
  yield* settle
  expect(yield* gpu.chatIsBusy).toBe(false)
})))

test("a request that fails or is given up gives its place back", () => run(Effect.gen(function* () {
  const gpu = yield* gate()
  const failing = post(gpu, () => Promise.reject(new Error("refused")))
  expect(yield* Effect.promise(() => failing(origin, { method: "POST" }).catch(error => error.message))).toBe("refused")
  yield* settle
  expect(yield* gpu.chatIsBusy).toBe(false)

  const scope = yield* Scope.make()
  yield* gpu.image.pipe(Scope.extend(scope))
  let sent = false
  const abort = new AbortController()
  const held = post(gpu, async () => { sent = true; return new Response() })(origin, { method: "POST", signal: abort.signal }).then(() => "answered", error => error.name)
  yield* settle
  abort.abort()
  expect(yield* Effect.promise(() => held)).toBe("AbortError")
  yield* Scope.close(scope, Exit.void)
  yield* settle
  expect(sent).toBe(false)
  expect(yield* gpu.chatIsBusy).toBe(false)
})))

test("each answer on a socket has its own turn", () => run(Effect.gen(function* () {
  const gpu = yield* gate()
  const turns = makeSocketTurns(gpu)
  yield* turns.sent(JSON.stringify({ type: "response.create", model: "m" }))
  expect(yield* gpu.chatIsBusy).toBe(true)
  yield* turns.received(JSON.stringify({ type: "response.output_text.delta", delta: "hi" }))
  expect(yield* gpu.chatIsBusy).toBe(true)
  yield* turns.received(JSON.stringify({ type: "response.completed" }))
  expect(yield* gpu.chatIsBusy).toBe(false)
  yield* turns.sent(new TextEncoder().encode(JSON.stringify({ type: "response.create" })))
  yield* turns.close
  expect(yield* gpu.chatIsBusy).toBe(false)
})))
