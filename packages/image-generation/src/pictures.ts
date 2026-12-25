import { createHash } from "node:crypto"
import { FileSystem, Path } from "@effect/platform"
import { type ImageContent, ImageNotFound, ImageStorageFailed, PictureId, PictureRefused } from "@magnitudedev/acn-protocol"
import { writeFileAtomic } from "@magnitudedev/utils/atomic-file"
import { Effect } from "effect"

export const MAX_PICTURE_BYTES = 40 * 1024 ** 2

const mediaTypes = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const
type Extension = keyof typeof mediaTypes

/** The kind of picture its first bytes say it is, whatever its name was. */
const extensionOf = (bytes: Uint8Array): Extension | undefined => {
  const start = Buffer.from(bytes.subarray(0, 12)).toString("latin1")
  return start.startsWith("\x89PNG\r\n\x1a\n") ? "png" : start.startsWith("\xff\xd8\xff") ? "jpg" : start.startsWith("RIFF") && start.endsWith("WEBP") ? "webp" : undefined
}

/** The pictures workflows start from. Each is named by its content, so choosing one again adds nothing. */
export interface PictureStore {
  readonly add: (bytes: Uint8Array) => Effect.Effect<PictureId, PictureRefused | ImageStorageFailed>
  readonly read: (id: PictureId) => Effect.Effect<ImageContent, ImageNotFound | ImageStorageFailed>
}

export const makePictureStore = ({ directory }: { readonly directory: string }): Effect.Effect<PictureStore, never, FileSystem.FileSystem | Path.Path> => Effect.gen(function* () {
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const failed = (doing: string) => (error: { readonly message: string }) => new ImageStorageFailed({ message: `Couldn’t ${doing} the picture: ${error.message}` })
  return {
    add: bytes => Effect.gen(function* () {
      const extension = extensionOf(bytes)
      if (extension === undefined) return yield* new PictureRefused({ reason: "NotAPicture" })
      if (bytes.length > MAX_PICTURE_BYTES) return yield* new PictureRefused({ reason: "TooLarge" })
      const id = PictureId.make(`${createHash("sha256").update(bytes).digest("hex")}.${extension}`)
      yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 }).pipe(Effect.zipRight(writeFileAtomic(path.join(directory, id), bytes)), Effect.mapError(failed("save")), Effect.provide(context))
      return id
    }),
    read: id => fs.readFile(path.join(directory, id)).pipe(
      Effect.mapError(error => error._tag === "SystemError" && error.reason === "NotFound" ? new ImageNotFound({ id }) : failed("read")(error)),
      Effect.map(bytes => ({ mediaType: mediaTypes[id.slice(id.lastIndexOf(".") + 1) as Extension], bytes })),
    ),
  }
})
