import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FetchHttpClient } from "@effect/platform"
import { BunContext } from "@effect/platform-bun"
import { type ImageRun, isRunActive, WorkflowId, type WorkflowDraft } from "@magnitudedev/acn-protocol"
import { Effect, Layer, Option, Schema, type Scope } from "effect"
import { makeComfyConnection } from "./connection"
import { makeImageStore } from "./image-store"
import { makeImageRuns } from "./runs"
import { type FakeComfy, startFakeComfy } from "./testing/fake-comfy"
import { testFiles, testNodes, textToImage } from "./testing/text-to-image"
import { makeWorkflowStore } from "./workflow-store"
import { NodeDescriptions } from "./comfy-client"

let root: string
beforeAll(() => { root = mkdtempSync(join(tmpdir(), "images-runs-")) })
afterAll(() => rmSync(root, { recursive: true, force: true }))
let count = 0
const directory = () => { const path = join(root, String(count++)); mkdirSync(path); return path }
const services = Layer.merge(FetchHttpClient.layer, BunContext.layer)
const run = <A, E>(effect: Effect.Effect<A, E, Layer.Layer.Success<typeof services> | Scope.Scope>) => Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(services)))
const ID = WorkflowId.make("text-to-image")

/** The node descriptions with these model files present, as ComfyUI lists them. */
const nodesWith = (files: { readonly unet?: string[]; readonly clip?: string[]; readonly vae?: string[] } = {}) => {
  const nodes = structuredClone(Schema.encodeSync(NodeDescriptions)(testNodes)) as Record<string, { input: { required: Record<string, unknown[]> } }>
  nodes.UNETLoader!.input.required.unet_name = [files.unet ?? ["z_int8.safetensors"]]
  nodes.CLIPLoader!.input.required.clip_name = [files.clip ?? ["qwen_fp8.safetensors"]]
  nodes.VAELoader!.input.required.vae_name = [files.vae ?? ["sub/ae.safetensors"]]
  return nodes
}
const setup = (fake: FakeComfy, path = directory(), draft: WorkflowDraft = textToImage) => Effect.gen(function* () {
  const connection = yield* makeComfyConnection({ directory: path, onChange: Effect.void })
  yield* connection.connect(fake.address)
  const workflows = yield* makeWorkflowStore({ directory: join(path, "workflows"), defaults: Effect.succeed([{ id: ID, name: "Text to image", draft }]), nodes: Effect.succeed(testNodes), files: testFiles, onChange: () => Effect.void })
  const images = yield* makeImageStore({ directory: join(path, "saved"), onChange: Effect.void })
  const runs = yield* makeImageRuns({ directory: path, connection, workflows, images, files: testFiles, giveUpAfter: "300 millis" })
  return { path, connection, workflows, images, runs }
})
type Runs = Effect.Effect.Success<ReturnType<typeof setup>>["runs"]
const settled = (runs: Runs) => Effect.gen(function* () {
  for (;;) {
    const current = yield* runs.current
    if (Option.exists(current, value => !isRunActive(value))) return Option.getOrThrow(current)
    yield* Effect.sleep("10 millis")
  }
}).pipe(Effect.timeout("4 seconds"))
const submitted = (fake: FakeComfy) => Effect.sync(() => fake.running[0]).pipe(Effect.delay("10 millis"), Effect.repeat({ until: id => id !== undefined }), Effect.map(id => id!), Effect.timeout("2 seconds"))
const picture = new Uint8Array([137, 80, 78, 71, 1, 2, 3])

test("a finished run saves its images with the workflow, settings and seed that made them", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ nodes: nodesWith() })
  const { runs, images } = yield* setup(fake)
  const started = yield* runs.start(ID)
  const id = yield* submitted(fake)
  expect(id).toBe(started.id)
  fake.finish(id, { "a.png": picture, "b.png": picture })
  const { state } = yield* settled(runs)
  expect(state).toMatchObject({ _tag: "Finished" })
  const page = yield* images.list({ offset: 0, limit: 10 })
  expect(page.total).toBe(2)
  expect(page.images[0]).toMatchObject({ run: id, workflow: { id: ID, name: "Text to image" }, draft: textToImage })
  const sent = fake.requests.find(({ path }) => path === "/prompt")!.body as { prompt: Record<string, { inputs: Record<string, unknown> }> }
  expect(sent.prompt["3"]!.inputs.seed).toBe(page.images[0]!.seed)
  expect(sent.prompt["29"]!.inputs.vae_name).toBe("sub/ae.safetensors")
  expect(yield* images.read(page.images[0]!.id)).toEqual({ mediaType: "image/png", bytes: picture })
})))

test("a prompt reaches ComfyUI exactly as written", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ nodes: nodesWith() })
  const { runs, workflows } = yield* setup(fake)
  const text = `He said "hi"\n\ttab \\ back 🐈‍⬛ é ${"x".repeat(20_000)}`
  yield* workflows.edit(ID, [{ _tag: "SetSetting", setting: "prompt", value: text }], { author: "User", summary: "" })
  yield* runs.start(ID)
  yield* submitted(fake)
  const sent = fake.requests.find(({ path }) => path === "/prompt")!.body as { prompt: Record<string, { inputs: Record<string, unknown> }> }
  expect(sent.prompt["27"]!.inputs.text).toBe(text)
})))

test("a dropped progress connection still finishes", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ nodes: nodesWith() })
  const { runs } = yield* setup(fake)
  yield* runs.start(ID)
  const id = yield* submitted(fake)
  yield* Effect.sleep("50 millis")
  fake.dropSockets()
  yield* Effect.sleep("50 millis")
  fake.finish(id, { "a.png": picture })
  expect((yield* settled(runs)).state._tag).toBe("Finished")
})))

test("missing files, a second run and no connection are refused with the reason", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ nodes: nodesWith({ unet: [], vae: [] }) })
  const { runs, connection } = yield* setup(fake)
  expect(yield* Effect.flip(runs.start(ID))).toMatchObject({ reason: { _tag: "NotReady", missing: ["z_int8.safetensors", "ae.safetensors"] } })
  expect(fake.requests.some(({ path }) => path === "/prompt")).toBe(false)
  const ready = yield* startFakeComfy({ nodes: nodesWith() })
  yield* connection.connect(ready.address)
  yield* runs.start(ID)
  expect(yield* Effect.flip(runs.start(ID))).toMatchObject({ reason: { _tag: "AlreadyRunning" } })
  const other = yield* setup(ready)
  yield* other.connection.reset
  expect(yield* Effect.flip(other.runs.start(ID))).toMatchObject({ reason: { _tag: "NotConnected" } })
})))

test("running out of memory, a refusal and another failure are told apart", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ nodes: nodesWith() })
  const { runs } = yield* setup(fake)
  yield* runs.start(ID)
  fake.fail(yield* submitted(fake), "torch.OutOfMemoryError", "Allocation on device 0 would exceed allowed memory.")
  expect((yield* settled(runs)).state).toMatchObject({ failure: { _tag: "OutOfMemory" } })
  yield* runs.start(ID)
  fake.fail(yield* submitted(fake), "ValueError", "bad thing")
  expect((yield* settled(runs)).state).toMatchObject({ failure: { _tag: "Failed", message: "bad thing" } })
  const refusing = yield* startFakeComfy({ nodes: nodesWith(), rejection: { error: { message: "Nope" }, node_errors: { "3": { errors: [{ message: "Value too big", details: "steps" }] } } } })
  const other = yield* setup(refusing)
  yield* other.runs.start(ID)
  expect((yield* settled(other.runs)).state).toMatchObject({ failure: { _tag: "Rejected", reasons: ["Value too big: steps"] } })
})))

test("cancelling stops only this run's job", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ nodes: nodesWith() })
  const { runs, path } = yield* setup(fake)
  const { id } = yield* runs.start(ID)
  yield* submitted(fake)
  fake.running.push("someone-elses")
  yield* runs.cancel(id)
  expect((yield* settled(runs)).state._tag).toBe("Cancelled")
  expect(fake.running).toEqual(["someone-elses"])
  expect(existsSync(join(path, "run.json"))).toBe(false)
})))

test("a run that finished while the service was down is saved after the restart", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ nodes: nodesWith() })
  const path = directory()
  const id = yield* Effect.scoped(Effect.gen(function* () {
    const { runs } = yield* setup(fake, path)
    yield* runs.start(ID)
    return yield* submitted(fake)
  }))
  fake.finish(id, { "a.png": picture })
  const { runs, images } = yield* setup(fake, path)
  yield* runs.recover
  expect((yield* settled(runs)).state._tag).toBe("Finished")
  expect((yield* images.list({ offset: 0, limit: 10 })).total).toBe(1)
})))

test("starting again first saves a run left from before the restart", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ nodes: nodesWith() })
  const path = directory()
  const id = yield* Effect.scoped(Effect.gen(function* () {
    yield* (yield* setup(fake, path)).runs.start(ID)
    return yield* submitted(fake)
  }))
  fake.finish(id, { "a.png": picture })
  const { runs, images } = yield* setup(fake, path)
  expect(yield* Effect.flip(runs.start(ID))).toMatchObject({ reason: { _tag: "AlreadyRunning" } })
  yield* settled(runs)
  expect((yield* images.list({ offset: 0, limit: 10 })).total).toBe(1)
  expect((yield* runs.start(ID)).id).not.toBe(id as never)
})))

test("when ComfyUI restarts and forgets the run, it fails with a clear reason", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ nodes: nodesWith() })
  const { runs, path, connection } = yield* setup(fake)
  yield* runs.start(ID)
  yield* submitted(fake)
  yield* Effect.promise(() => fake.stop())
  expect((yield* settled(runs)).state).toMatchObject({ failure: { _tag: "StoppedResponding" } })
  yield* startFakeComfy({ nodes: nodesWith(), port: Number(new URL(fake.address).port) })
  yield* connection.refresh
  yield* runs.recover
  expect((yield* settled(runs)).state).toMatchObject({ failure: { _tag: "Lost" } })
  expect(existsSync(join(path, "run.json"))).toBe(false)
})))

test("images are listed newest first in pages, and deleting one removes only Magnitude's copy", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ nodes: nodesWith() })
  const { runs, images } = yield* setup(fake)
  for (const name of ["one.png", "two.png", "three.png"]) {
    yield* runs.start(ID)
    fake.finish(yield* submitted(fake), { [name]: new Uint8Array([name.length]) })
    yield* settled(runs)
  }
  const first = yield* images.list({ offset: 0, limit: 2 })
  expect([first.total, first.images.length]).toEqual([3, 2])
  expect((yield* images.read(first.images[0]!.id)).bytes).toEqual(new Uint8Array([9]))
  yield* images.remove(first.images[0]!.id)
  expect((yield* images.list({ offset: 0, limit: 2 })).total).toBe(2)
  expect(yield* Effect.flip(images.read(first.images[0]!.id))).toMatchObject({ _tag: "ImageNotFound" })
  expect(fake.requests.filter(({ method, path }) => method === "POST" && path !== "/prompt")).toEqual([])
})))
