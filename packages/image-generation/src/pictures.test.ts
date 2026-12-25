import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BunContext } from "@effect/platform-bun"
import { PictureId } from "@magnitudedev/acn-protocol"
import { Effect } from "effect"
import { makePictureStore, MAX_PICTURE_BYTES } from "./pictures"

let root: string
beforeAll(() => { root = mkdtempSync(join(tmpdir(), "images-pictures-")) })
afterAll(() => rmSync(root, { recursive: true, force: true }))
const run = <A, E>(effect: Effect.Effect<A, E, BunContext.BunContext>) => Effect.runPromise(Effect.provide(effect, BunContext.layer))
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1])
const webp = new Uint8Array([...new TextEncoder().encode("RIFF"), 1, 0, 0, 0, ...new TextEncoder().encode("WEBPVP8 ")])

test("a picture is kept once and read back as it was", () => run(Effect.gen(function* () {
  const directory = join(root, "kept")
  const store = yield* makePictureStore({ directory })
  const id = yield* store.add(png)
  expect(yield* store.add(png)).toBe(id)
  expect(readdirSync(directory)).toEqual([id])
  expect(yield* store.read(id)).toEqual({ mediaType: "image/png", bytes: png })
  expect((yield* store.read(yield* store.add(jpeg))).mediaType).toBe("image/jpeg")
  expect((yield* store.read(yield* store.add(webp))).mediaType).toBe("image/webp")
})))

test("what isn't a usable picture is refused, whatever it's called", () => run(Effect.gen(function* () {
  const store = yield* makePictureStore({ directory: join(root, "refused") })
  for (const bytes of [new Uint8Array(), new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), new TextEncoder().encode("RIFF1234WAVE")])
    expect(yield* Effect.flip(store.add(bytes))).toMatchObject({ _tag: "PictureRefused", reason: "NotAPicture" })
  const large = new Uint8Array(MAX_PICTURE_BYTES + 1)
  large.set(png)
  expect(yield* Effect.flip(store.add(large))).toMatchObject({ _tag: "PictureRefused", reason: "TooLarge" })
})))

test("a picture that is gone is reported", () => run(Effect.gen(function* () {
  const store = yield* makePictureStore({ directory: join(root, "gone") })
  expect(yield* Effect.flip(store.read(PictureId.make(`${"a".repeat(64)}.png`)))).toMatchObject({ _tag: "ImageNotFound" })
})))
