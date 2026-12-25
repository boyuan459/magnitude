import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FetchHttpClient } from "@effect/platform"
import { BunContext } from "@effect/platform-bun"
import { Effect, Either, Layer, Option, type Scope } from "effect"
import { makeComfyConnection, parseComfyAddress } from "./connection"
import { fakeStats, startFakeComfy } from "./testing/fake-comfy"

let root: string
beforeAll(() => { root = mkdtempSync(join(tmpdir(), "images-connection-")) })
afterAll(() => rmSync(root, { recursive: true, force: true }))
let count = 0
const directory = () => { const path = join(root, String(count++)); mkdirSync(path); return path }

const services = Layer.merge(FetchHttpClient.layer, BunContext.layer)
const run = <A, E>(effect: Effect.Effect<A, E, Layer.Layer.Success<typeof services> | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(services)))

test("completes and tidies an address, and refuses what can't be one", () => {
  const parsed = (text: string) => Either.getOrNull(parseComfyAddress(text))
  expect(parsed(" 127.0.0.1:8188/ ")).toBe("http://127.0.0.1:8188")
  expect(parsed("localhost:8188")).toBe("http://localhost:8188")
  expect(parsed("https://box.local/comfy/")).toBe("https://box.local/comfy")
  expect(parsed("ftp://box")).toBeNull()
  expect(parsed("not an address")).toBeNull()
  expect(parsed("")).toBeNull()
})

test("starts at the default address, not connected", () => run(Effect.gen(function* () {
  const connection = yield* makeComfyConnection({ directory: directory(), onChange: Effect.void })
  expect(yield* connection.state).toEqual({ _tag: "NotConnected", address: "http://127.0.0.1:8188", reason: "NeverConnected" })
})))

test("connecting reports the version, graphics card, add-on and suggested folder", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({
    nodes: { UnetLoaderGGUF: { input: {}, output: ["MODEL"] } },
    folders: [{ name: "vae", folders: ["/data/models/vae", "/other/vae"] }, { name: "diffusion_models", folders: ["/data/models/unet", "/data/models/diffusion_models"] }],
  })
  const connection = yield* makeComfyConnection({ directory: directory(), onChange: Effect.void })
  expect(yield* connection.connect(fake.address)).toEqual({
    _tag: "Connected", address: fake.address, version: "0.49.3", isLocal: true, hasGguf: true,
    gpu: Option.some({ name: "NVIDIA GeForce RTX 4080 SUPER", vramBytes: 16_700_000_000 }),
    modelsFolder: Option.some({ path: "/data/models", confirmed: false }),
  })
})))

test("a computer without a supported graphics card reports none", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ stats: { ...fakeStats, devices: [{ name: "cpu", type: "cpu", vram_total: 32e9, vram_free: 1e9 }] } })
  const connection = yield* makeComfyConnection({ directory: directory(), onChange: Effect.void })
  expect(yield* connection.connect(fake.address)).toMatchObject({ gpu: Option.none(), modelsFolder: Option.none() })
})))

test("another program at the address is reported and the address is kept", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy({ html: true })
  const connection = yield* makeComfyConnection({ directory: directory(), onChange: Effect.void })
  expect(yield* connection.connect(fake.address)).toEqual({ _tag: "NotConnected", address: fake.address, reason: "NotComfyUI" })
})))

test("the address, folder and node descriptions survive a restart, even while ComfyUI is stopped", () => run(Effect.gen(function* () {
  const data = directory()
  const models = directory()
  const fake = yield* startFakeComfy({ nodes: { SaveImage: { input: {}, output: [], output_node: true } } })
  const first = yield* makeComfyConnection({ directory: data, onChange: Effect.void })
  yield* first.connect(fake.address)
  yield* first.setModelsFolder(models)
  yield* Effect.promise(() => fake.stop())
  const second = yield* makeComfyConnection({ directory: data, onChange: Effect.void })
  yield* second.refresh
  expect(yield* second.state).toEqual({ _tag: "NotConnected", address: fake.address, reason: "ComfyUnreachable" })
  expect(Object.keys(Option.getOrThrow(yield* second.nodes))).toEqual(["SaveImage"])
  expect(yield* second.modelsFolder).toEqual(Option.some({ path: models, confirmed: true }))
})))

test("losing and regaining ComfyUI changes the state and announces it", () => run(Effect.gen(function* () {
  let changes = 0
  const fake = yield* startFakeComfy()
  const connection = yield* makeComfyConnection({ directory: directory(), onChange: Effect.sync(() => { changes++ }) })
  yield* connection.connect(fake.address)
  const connected = changes
  yield* connection.refresh
  expect(changes).toBe(connected)
  yield* Effect.promise(() => fake.stop())
  yield* connection.refresh
  expect((yield* connection.state)._tag).toBe("NotConnected")
  expect(changes).toBe(connected + 1)
  yield* startFakeComfy({ port: Number(new URL(fake.address).port) })
  yield* connection.refresh
  expect((yield* connection.state)._tag).toBe("Connected")
})))

test("a missing folder is refused, and resetting returns to the default address", () => run(Effect.gen(function* () {
  const fake = yield* startFakeComfy()
  const connection = yield* makeComfyConnection({ directory: directory(), onChange: Effect.void })
  yield* connection.connect(fake.address)
  expect(yield* Effect.flip(connection.setModelsFolder(join(root, "missing")))).toMatchObject({ _tag: "ComfyFolderUnusable", reason: "NotFound" })
  expect(yield* connection.reset).toEqual({ _tag: "NotConnected", address: "http://127.0.0.1:8188", reason: "NeverConnected" })
})))

test("connecting again announces new nodes even when the connection looks the same", () => run(Effect.gen(function* () {
  const nodes: Record<string, unknown> = {}
  const fake = yield* startFakeComfy({ nodes })
  let announced = 0
  const connection = yield* makeComfyConnection({ directory: directory(), onChange: Effect.sync(() => { announced++ }) })
  yield* connection.connect(fake.address)
  nodes.NewNode = { input: {}, output: [] }
  const before = announced
  yield* connection.connect(fake.address)
  expect(announced).toBe(before + 1)
  expect(Object.keys(Option.getOrThrow(yield* connection.nodes))).toEqual(["NewNode"])
})))

test("nodes without a display name, and ones that make no sense, don't stop the connection", () => run(Effect.gen(function* () {
  // LatentAdd as ComfyUI 0.49.3 sends it.
  const fake = yield* startFakeComfy({ nodes: {
    LatentAdd: { input: { required: { samples1: ["LATENT"], samples2: ["LATENT"] } }, output: ["LATENT"], output_node: false, display_name: null, description: "" },
    Broken: { input: "nothing", output: null },
  } })
  const connection = yield* makeComfyConnection({ directory: directory(), onChange: Effect.void })
  expect(yield* connection.connect(fake.address)).toMatchObject({ _tag: "Connected" })
  expect(Object.keys(Option.getOrThrow(yield* connection.nodes))).toEqual(["LatentAdd"])
})))
