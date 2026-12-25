import { afterAll, beforeAll, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { FetchHttpClient } from "@effect/platform"
import { BunContext } from "@effect/platform-bun"
import type { ModelFileState } from "@magnitudedev/acn-protocol"
import { Effect, Layer, Option, Schema, type Scope } from "effect"
import type { CatalogModel } from "./catalog"
import { NodeDescriptions } from "./comfy-client"
import { makeComfyConnection } from "./connection"
import { makeModelFiles } from "./model-files"
import { startFakeComfy } from "./testing/fake-comfy"
import { testNodes, textToImage } from "./testing/text-to-image"

let root: string
beforeAll(() => { root = mkdtempSync(join(tmpdir(), "images-files-")) })
afterAll(() => rmSync(root, { recursive: true, force: true }))
let count = 0
const services = Layer.merge(FetchHttpClient.layer, BunContext.layer)
const run = <A, E>(effect: Effect.Effect<A, E, Layer.Layer.Success<typeof services> | Scope.Scope>) => Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(services)))
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const content = new Uint8Array(300_000).map((_, index) => index * 7 % 251)
const NAME = "z_int8.safetensors"
const REF = { model: "z-image", size: "int8" }

const listed = (loader = "UNETLoader"): CatalogModel => ({
  id: "z-image", name: "Z", tag: "Text to image", released: null, license: "Apache 2.0", maker: "m", publisher: "p", description: "d", kind: "diffusion_models",
  sizes: [{ id: "int8", label: "Int8", quality: "Good", repository: "org/z", revision: "abc", path: `split/${NAME}`, bytes: content.length, sha256: sha(content), loader, vramBytes: null }],
})

/** Every file under a folder with its content's hash. */
const snapshot = (folder: string): Record<string, string> => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => [join(entry.parentPath, entry.name).slice(folder.length + 1), sha(readFileSync(join(entry.parentPath, entry.name)))]))
const modelNames = (folder: string) => Object.keys(snapshot(folder)).filter(name => /\.(safetensors|gguf|sft|ckpt|pt|pth|bin)$/.test(name))

/** A publisher's site. It can break off, send other bytes, or wait partway. */
const startHub = (options: { bytes?: Uint8Array; breakAfter?: number; hold?: Promise<void> } = {}) => Effect.acquireRelease(Effect.sync(() => {
  const requests: Array<{ path: string; range: string | null }> = []
  const state = { ...options }
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => {
    const range = request.headers.get("range")
    requests.push({ path: new URL(request.url).pathname, range })
    const bytes = state.bytes ?? content
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range ?? "") ?? []
    if (from === undefined) return new Response(new Uint8Array(bytes))
    const part = bytes.slice(Number(from), Number(to) + 1)
    const headers = { "content-range": `bytes ${from}-${to}/${bytes.length}`, "content-length": String(part.length) }
    if (part.length <= 1 || (state.hold === undefined && state.breakAfter === undefined)) return new Response(part, { status: 206, headers })
    return new Response(new ReadableStream({ async start(controller) {
      controller.enqueue(part.slice(0, state.breakAfter ?? 1000))
      if (state.hold) { await state.hold; controller.enqueue(part.slice(state.breakAfter ?? 1000)); controller.close() }
    } }), { status: 206, headers: { "content-range": headers["content-range"] } })
  } })
  return { url: `http://127.0.0.1:${server.port}`, requests, state, stop: () => server.stop(true) }
}), hub => Effect.sync(() => hub.stop()))

const setup = (options: { hub: string; loader?: string; comfyFolder?: boolean; remoteFree?: number }) => Effect.gen(function* () {
  const directory = join(root, String(count++))
  const models = join(directory, "models")
  const kind = join(models, "diffusion_models")
  mkdirSync(kind, { recursive: true })
  const nodes = structuredClone(Schema.encodeSync(NodeDescriptions)(testNodes)) as Record<string, { input: { required: Record<string, unknown[]> } }>
  // ComfyUI looks at its folders each time it's asked.
  Object.defineProperty(nodes.UNETLoader!.input.required, "unet_name", { enumerable: true, get: () => [modelNames(kind)] })
  const fake = yield* startFakeComfy({ nodes, folders: [{ name: "diffusion_models", folders: [options.comfyFolder === false ? "/elsewhere/diffusion_models" : kind] }] })
  const connection = yield* makeComfyConnection({ directory, onChange: Effect.void })
  yield* connection.connect(fake.address)
  yield* connection.setModelsFolder(models)
  const files = yield* makeModelFiles({
    directory, connection, catalog: [listed(options.loader)], hub: options.hub, onChange: Effect.void,
    freeBytes: () => Effect.succeed(options.remoteFree ?? 1e12),
    policy: { retryDelay: "10 millis", retryMaxDelay: "10 millis", retryWindow: "50 millis", stallTimeout: "5 seconds" },
  })
  const draft = { ...textToImage, files: textToImage.files.filter(({ id }) => id === "model") }
  const state = Effect.map(files.state(draft), found => found[0]!.state)
  const until = (done: (state: ModelFileState) => boolean) => state.pipe(Effect.delay("10 millis"), Effect.repeat({ until: done }), Effect.timeout("4 seconds"))
  return { directory, models, kind, connection, files, draft, state, until }
})
const isReady = ({ _tag }: ModelFileState) => _tag === "Ready"

test("a missing file is downloaded under its own name into ComfyUI's folder and checked", () => run(Effect.gen(function* () {
  const hub = yield* startHub()
  const { files, kind, state, until } = yield* setup({ hub: hub.url })
  expect(yield* state).toEqual({ _tag: "Missing", keptBytes: 0 })
  yield* files.download(REF)
  expect(yield* until(isReady)).toEqual({ _tag: "Ready", downloadedHere: true, differentVersion: false })
  expect(snapshot(kind)).toEqual({ [NAME]: sha(content) })
  expect(hub.requests[0]!.path).toBe(`/org/z/resolve/abc/split/${NAME}`)
  expect((yield* files.downloaded).map(({ size }) => size)).toEqual(["int8"])
})))

test("a file the user already has is used as it is, in any subfolder, with no download", () => run(Effect.gen(function* () {
  const hub = yield* startHub()
  const { files, kind, state } = yield* setup({ hub: hub.url })
  mkdirSync(join(kind, "mine"))
  writeFileSync(join(kind, "mine", NAME), "another version")
  expect(yield* state).toEqual({ _tag: "Ready", downloadedHere: false, differentVersion: true })
  yield* files.download(REF)
  expect(hub.requests).toEqual([])
  expect(yield* Effect.flip(files.remove(REF))).toMatchObject({ reason: { _tag: "NotOurs" } })
  expect(readFileSync(join(kind, "mine", NAME), "utf8")).toBe("another version")
})))

/** What a folder holds once the download has tidied up, which it does after saying how it ended. */
const leaves = (folder: string, expected: Record<string, string>) => Effect.gen(function* () {
  for (let tries = 0; tries < 100 && Object.keys(snapshot(folder)).length !== Object.keys(expected).length; tries++) yield* Effect.sleep("10 millis")
  expect(snapshot(folder)).toEqual(expected)
})

test("a stopped download continues from where it was, and ComfyUI never sees a partial file", () => run(Effect.gen(function* () {
  const hub = yield* startHub({ hold: new Promise(() => {}), breakAfter: 100_000 })
  const { files, kind, until } = yield* setup({ hub: hub.url })
  yield* files.download(REF)
  yield* until(state => state._tag === "Downloading" && state.receivedBytes === 100_000)
  expect(modelNames(kind)).toEqual([])
  yield* files.cancel(REF)
  expect(yield* until(state => state._tag === "Missing")).toEqual({ _tag: "Missing", keptBytes: 100_000 })
  let release = () => {}
  hub.state.hold = new Promise<void>((resolve) => { release = resolve })
  hub.state.breakAfter = 0
  hub.requests.length = 0
  yield* files.download(REF)
  expect(yield* until(state => state._tag === "Downloading")).toMatchObject({ receivedBytes: 100_000 })
  release()
  yield* until(isReady)
  expect(hub.requests.at(-1)!.range).toBe(`bytes=100000-${content.length - 1}`)
  expect(snapshot(kind)).toEqual({ [NAME]: sha(content) })
})))

test("a file with a bad checksum is discarded and the user's own files are untouched", () => run(Effect.gen(function* () {
  const hub = yield* startHub({ bytes: new Uint8Array(content.length) })
  const { files, models, kind, until } = yield* setup({ hub: hub.url })
  writeFileSync(join(kind, "mine.safetensors"), "mine")
  writeFileSync(join(models, "notes.txt"), "notes")
  const before = snapshot(models)
  yield* files.download(REF)
  expect(yield* until(state => state._tag === "Failed")).toEqual({ _tag: "Failed", reason: "Corrupt" })
  yield* leaves(models, before)
  hub.state.bytes = content
  yield* files.download(REF)
  yield* until(isReady)
  yield* files.remove(REF)
  expect(snapshot(models)).toEqual(before)
})))

test("when the name appears during the download, that file is kept", () => run(Effect.gen(function* () {
  let release = () => {}
  const hub = yield* startHub({ hold: new Promise<void>(resolve => { release = resolve }) })
  const { files, kind, until } = yield* setup({ hub: hub.url })
  yield* files.download(REF)
  yield* until(state => state._tag === "Downloading" && state.receivedBytes > 0)
  writeFileSync(join(kind, NAME), "the user's")
  release()
  yield* until(state => state._tag === "Ready" && !state.downloadedHere)
  yield* leaves(kind, { [NAME]: sha(new TextEncoder().encode("the user's")) })
})))

test("a file changed since its download is not deleted", () => run(Effect.gen(function* () {
  const hub = yield* startHub()
  const { files, kind, until } = yield* setup({ hub: hub.url })
  yield* files.download(REF)
  yield* until(isReady)
  writeFileSync(join(kind, NAME), "edited")
  expect(yield* Effect.flip(files.remove(REF))).toMatchObject({ reason: { _tag: "NotOurs" } })
  expect(existsSync(join(kind, NAME))).toBe(true)
})))

test("problems are reported before anything is downloaded", () => run(Effect.gen(function* () {
  const hub = yield* startHub()
  const full = yield* setup({ hub: hub.url, remoteFree: 1000 })
  expect(yield* Effect.flip(full.files.download(REF))).toMatchObject({ reason: { _tag: "NotEnoughSpace", freeBytes: 1000 } })
  const elsewhere = yield* setup({ hub: hub.url, comfyFolder: false })
  expect(yield* Effect.flip(elsewhere.files.download(REF))).toMatchObject({ reason: { _tag: "FolderNotSearched", path: elsewhere.models } })
  const off = yield* setup({ hub: hub.url })
  yield* off.connection.reset
  expect(yield* off.state).toEqual({ _tag: "Unknown" })
  expect(yield* Effect.flip(off.files.download(REF))).toMatchObject({ reason: { _tag: "NotConnected" } })
  expect(yield* Effect.flip(full.files.download({ model: "z-image", size: "huge" }))).toMatchObject({ reason: { _tag: "NotListed" } })
  expect(hub.requests).toEqual([])
})))

test("a size whose loader ComfyUI lacks needs its add-on, and an unlisted file isn't available", () => run(Effect.gen(function* () {
  const { files, state, draft } = yield* setup({ hub: "http://127.0.0.1:1", loader: "LoaderFromAnAddOn" })
  expect(yield* state).toEqual({ _tag: "NeedsAddOn" })
  const own = { ...draft, files: [{ _tag: "LocalOnly" as const, id: "model", at: draft.files[0]!.at, filename: "own.safetensors" }] }
  const [file] = yield* files.state(own)
  expect(file).toMatchObject({ filename: "own.safetensors", listed: Option.none(), state: { _tag: "NotAvailable" } })
  expect(basename(file!.filename)).toBe(file!.filename)
})))
