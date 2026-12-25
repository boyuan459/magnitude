import { FileSystem, Path } from "@effect/platform"
import { type ImageContent, ImageId, ImageNotFound, type ImagePage, type ImageRunId, ImageStorageFailed, GeneratedImage } from "@magnitudedev/acn-protocol"
import { writeFileAtomic } from "@magnitudedev/utils/atomic-file"
import { Clock, Effect, Option, Schema } from "effect"

const mediaTypes: Readonly<Record<string, string>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" }
const extensionOf = (name: string) => { const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase(); return extension in mediaTypes ? extension : "png" }

/** A saved image and the name of the file holding its picture. */
const Entry = Schema.Struct({ ...GeneratedImage.fields, file: Schema.String.pipe(Schema.pattern(/^[a-z0-9-]+\.[a-z]+$/)) })

export interface ImageStore {
  /** Saves a run's pictures together, in order. */
  readonly save: (run: { readonly id: ImageRunId } & Pick<GeneratedImage, "workflow" | "draft" | "seed">, files: ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }>) => Effect.Effect<ReadonlyArray<ImageId>, ImageStorageFailed>
  /** Newest first. */
  readonly list: (page: { readonly offset: number; readonly limit: number }) => Effect.Effect<ImagePage, ImageStorageFailed>
  readonly read: (id: ImageId) => Effect.Effect<ImageContent, ImageNotFound | ImageStorageFailed>
  /** Deletes Magnitude's copy. ComfyUI's stays in its output folder. */
  readonly remove: (id: ImageId) => Effect.Effect<void, ImageNotFound | ImageStorageFailed>
}

export const makeImageStore = (options: { readonly directory: string; readonly onChange: Effect.Effect<void> }): Effect.Effect<ImageStore, never, FileSystem.FileSystem | Path.Path> => Effect.gen(function* () {
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const at = (name: string) => path.join(options.directory, name)
  const failed = (doing: string) => (error: { readonly message: string }) => new ImageStorageFailed({ message: `Couldn’t ${doing} images: ${error.message}` })
  const load = (id: ImageId) => Effect.gen(function* () {
    if (!(yield* fs.exists(at(`${id}.json`)))) return yield* new ImageNotFound({ id })
    return yield* fs.readFileString(at(`${id}.json`)).pipe(Effect.flatMap(Schema.decode(Schema.parseJson(Entry))))
  }).pipe(Effect.mapError(error => error._tag === "ImageNotFound" ? error : failed("read")(error)))

  return {
    save: ({ id: run, workflow, draft, seed }, files) => Effect.gen(function* () {
      const createdAt = yield* Clock.currentTimeMillis
      yield* fs.makeDirectory(options.directory, { recursive: true, mode: 0o700 })
      const ids: ImageId[] = []
      // The first picture is saved last, so it's the newest and leads the list.
      for (const [index, { name, bytes }] of [...files.entries()].reverse()) {
        // Time first, then place in the run, so names sort by age.
        const id = ImageId.make(`${createdAt.toString(36).padStart(9, "0")}-${String(files.length - index).padStart(3, "0")}${run.slice(0, 8)}`)
        const file = `${id}.${extensionOf(name)}`
        yield* fs.writeFile(at(file), bytes, { mode: 0o600 })
        yield* Schema.encode(Schema.parseJson(Entry))({ id, run, workflow, draft, seed, createdAt, file }).pipe(Effect.flatMap(text => writeFileAtomic(at(`${id}.json`), text)))
        ids.unshift(id)
      }
      yield* options.onChange
      return ids
    }).pipe(Effect.mapError(failed("save")), Effect.provide(context)),
    list: ({ offset, limit }) => Effect.gen(function* () {
      const names = (yield* fs.exists(options.directory)) ? yield* fs.readDirectory(options.directory) : []
      const ids = names.flatMap(name => name.endsWith(".json") ? Option.toArray(Schema.decodeUnknownOption(ImageId)(name.slice(0, -5))) : []).sort().reverse()
      // One unreadable entry must not hide the others.
      const images = yield* Effect.forEach(ids.slice(offset, offset + limit), id => load(id).pipe(Effect.tapError(error => Effect.logWarning(`Skipping image ${id}: ${error.message}`)), Effect.option), { concurrency: 8 })
      return { images: images.flatMap(Option.toArray).map(({ file: _, ...image }) => image), total: ids.length }
    }).pipe(Effect.mapError(failed("list"))),
    read: id => Effect.gen(function* () {
      const { file } = yield* load(id)
      return { mediaType: mediaTypes[extensionOf(file)]!, bytes: yield* fs.readFile(at(file)).pipe(Effect.mapError(failed("read"))) }
    }),
    remove: id => Effect.gen(function* () {
      const { file } = yield* load(id)
      yield* Effect.all([fs.remove(at(`${id}.json`)), fs.remove(at(file), { force: true })]).pipe(Effect.mapError(failed("delete")))
      yield* options.onChange
    }),
  }
})
