import { expect, test } from "bun:test"
import { FetchHttpClient } from "@effect/platform"
import { Chunk, Effect, Either, Fiber, Option, type Scope, Stream } from "effect"
import type { HttpClient } from "@effect/platform"
import { makeComfyClient } from "./comfy-client"
import { startFakeComfy, type FakeComfy, type FakeComfyOptions } from "./testing/fake-comfy"

const ID = "3f0e7f0a-6a53-4f0e-9a51-0d6ad2a4b001"
const run = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(FetchHttpClient.layer)))
const withFake = <A, E>(options: FakeComfyOptions, use: (client: Effect.Effect.Success<ReturnType<typeof makeComfyClient>>, fake: FakeComfy) => Effect.Effect<A, E, Scope.Scope>) =>
  run(Effect.gen(function* () {
    const fake = yield* startFakeComfy(options)
    const result = yield* use(yield* makeComfyClient(fake.address, { timeout: "500 millis" }), fake)
    expect(fake.requests.filter(({ path }) => path.startsWith("/interrupt"))).toEqual([])
    return result
  }))

test("reads version, graphics card and memory", () => withFake({}, client => Effect.gen(function* () {
  const stats = yield* client.systemStats
  expect(stats.system.comfyui_version).toBe("0.49.3")
  expect(stats.devices[0]).toMatchObject({ type: "cuda", vram_total: 16_700_000_000 })
})))

test("reads node descriptions with their paid and output marks", () => withFake({ nodes: {
  SaveImage: { input: { required: { images: ["IMAGE"] } }, output: [], output_node: true },
  PaidNode: { input: {}, output: ["IMAGE"], output_node: false, api_node: true },
} }, client => Effect.gen(function* () {
  const nodes = yield* client.objectInfo
  expect(nodes.SaveImage).toMatchObject({ output_node: true, api_node: false })
  expect(nodes.PaidNode?.api_node).toBe(true)
})))

test("reads model folders, and reports none when the route is missing", async () => {
  const folders = [{ name: "vae", folders: ["/a/vae", "/b/vae"] }]
  expect(await withFake({ folders }, client => client.modelFolders)).toEqual(Option.some(folders))
  expect(await withFake({ withoutFolders: true }, client => client.modelFolders)).toEqual(Option.none())
})

test("lists the models of a kind, and none for a kind ComfyUI doesn't know", () => withFake({ models: { vae: ["ae.safetensors"] } }, client => Effect.gen(function* () {
  expect(yield* client.models("vae")).toEqual(["ae.safetensors"])
  expect(yield* client.models("nothing")).toEqual([])
})))

test("submits a graph under the given ID", () => withFake({}, (client, fake) => Effect.gen(function* () {
  const graph = { "1": { class_type: "SaveImage", inputs: { images: ["2", 0] } } }
  yield* client.submit(ID, graph)
  expect(fake.requests.at(-1)).toEqual({ method: "POST", path: "/prompt", body: { prompt_id: ID, client_id: ID, prompt: graph } })
})))

test("a refused graph carries ComfyUI's messages for each node", async () => {
  const result = await withFake({ rejection: {
    error: { type: "prompt_outputs_failed_validation", message: "Prompt outputs failed validation", details: "", extra_info: {} },
    node_errors: { "3": { errors: [{ type: "value_not_in_list", message: "Value not in list", details: "sampler_name: 'x'" }], class_type: "KSampler" } },
  } }, client => Effect.either(client.submit(ID, {})))
  expect(Either.isLeft(result) && result.left).toMatchObject({ _tag: "ComfyRejected", message: "Prompt outputs failed validation", nodeErrors: { "3": ["Value not in list: sampler_name: 'x'"] } })
})

test("history is none until a run ends, then lists its images or its error", () => withFake({}, (client, fake) => Effect.gen(function* () {
  expect(yield* client.history(ID)).toEqual(Option.none())
  fake.finish(ID, { "a.png": new Uint8Array([1, 2]) })
  expect(yield* client.history(ID)).toEqual(Option.some({ _tag: "Succeeded", images: [{ node: "9", filename: "a.png", subfolder: "", type: "output" }] }))
  fake.fail(ID, "torch.OutOfMemoryError", "Allocation on device")
  expect(yield* client.history(ID)).toEqual(Option.some({ _tag: "Failed", exceptionType: "torch.OutOfMemoryError", message: "KSampler: Allocation on device" }))
})))

test("fetches an image's bytes", () => withFake({}, (client, fake) => Effect.gen(function* () {
  fake.finish(ID, { "a b.png": new Uint8Array([1, 2, 3]) })
  expect(yield* client.view({ filename: "a b.png", subfolder: "", type: "output" })).toEqual(Option.some(new Uint8Array([1, 2, 3])))
  expect(yield* client.view({ filename: "gone.png", subfolder: "", type: "output" })).toEqual(Option.none())
})))

test("uploads input images to the temporary folder, which ComfyUI empties itself", () => withFake({}, (client, fake) => Effect.gen(function* () {
  expect(yield* client.uploadImage("cat.png", new Uint8Array([7]))).toBe("magnitude/cat.png [temp]")
  expect(fake.requests.at(-1)?.body).toMatchObject({ subfolder: "magnitude", type: "temp" })
  expect(fake.requests.at(-1)?.body).not.toHaveProperty("overwrite")
})))

test("cancels only the given job", () => withFake({}, (client, fake) => Effect.gen(function* () {
  yield* client.submit(ID, {})
  expect(yield* client.cancel(ID)).toBe(true)
  expect(fake.requests.at(-1)?.path).toBe(`/api/jobs/${ID}/cancel`)
})))

test("reports the jobs in the queue and frees memory", () => withFake({}, (client, fake) => Effect.gen(function* () {
  yield* client.submit(ID, {})
  expect(yield* client.queue).toEqual([ID])
  yield* client.free
  expect(fake.requests.at(-1)).toMatchObject({ path: "/free", body: { unload_models: true, free_memory: true } })
})))

test("follows a run's progress until it ends, ignoring other runs", () => withFake({}, (client, fake) => Effect.gen(function* () {
  const events = yield* Effect.fork(Stream.runCollect(client.progress(ID)))
  yield* Effect.sleep("10 millis").pipe(Effect.repeat({ until: () => fake.socketCount() === 1 }))
  fake.send("progress_state", { prompt_id: "other", nodes: { "1": { value: 9, max: 9, state: "finished" } } })
  fake.send("progress_state", { prompt_id: ID, nodes: { "1": { value: 1, max: 1, state: "finished" }, "2": { value: 2, max: 8, state: "running" } } })
  fake.send("executing", { node: null, prompt_id: ID })
  expect(Chunk.toReadonlyArray(yield* Fiber.join(events))).toEqual([{ finishedNodes: 1, runningFraction: 0.25 }])
})))

test("a dropped progress socket is reported", () => withFake({}, (client, fake) => Effect.gen(function* () {
  const events = yield* Effect.fork(Effect.either(Stream.runDrain(client.progress(ID))))
  yield* Effect.sleep("10 millis").pipe(Effect.repeat({ until: () => fake.socketCount() === 1 }))
  fake.dropSockets()
  expect(yield* Fiber.join(events)).toMatchObject({ _tag: "Left", left: { _tag: "ComfyUnreachable" } })
})))

test("another program, silence and no program are told apart", async () => {
  const failure = (options: FakeComfyOptions) => withFake(options, client => Effect.flip(client.systemStats))
  expect((await failure({ html: true }))._tag).toBe("NotComfyUI")
  expect((await failure({ stats: { hello: 1 } }))._tag).toBe("NotComfyUI")
  expect((await failure({ stall: true }))._tag).toBe("ComfyTimedOut")
  expect((await run(Effect.flatMap(makeComfyClient("http://127.0.0.1:1"), client => Effect.flip(client.systemStats))))._tag).toBe("ComfyUnreachable")
})
