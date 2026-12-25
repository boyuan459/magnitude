import { Rpc } from "@effect/rpc"
import { Schema } from "effect"
import {
  ComfyConnectionState,
  ComfyFolderUnusable,
  ImageStorageFailed,
  InvalidComfyAddress,
} from "../schemas/images"
import { atMostOnce, replaySafe } from "../transport/recovery"

const GetComfyConnection = Rpc.make("GetComfyConnection", {
  payload: Schema.Struct({}),
  success: ComfyConnectionState,
}).pipe(replaySafe)

/** Tests an address and keeps it, whether or not ComfyUI answers there; the state says what was found. */
const ConnectComfy = Rpc.make("ConnectComfy", {
  payload: Schema.Struct({ address: Schema.String.pipe(Schema.maxLength(2048)) }),
  success: ComfyConnectionState,
  error: Schema.Union(InvalidComfyAddress, ImageStorageFailed),
}).pipe(replaySafe)

/** Goes back to ComfyUI's default address without connecting. */
const ResetComfyAddress = Rpc.make("ResetComfyAddress", {
  payload: Schema.Struct({}),
  success: ComfyConnectionState,
  error: ImageStorageFailed,
}).pipe(replaySafe)

const SetComfyModelsFolder = Rpc.make("SetComfyModelsFolder", {
  payload: Schema.Struct({ path: Schema.String }),
  success: Schema.Struct({}),
  error: Schema.Union(ComfyFolderUnusable, ImageStorageFailed),
}).pipe(atMostOnce)

export const Images = {
  getComfyConnection: GetComfyConnection,
  connectComfy: ConnectComfy,
  resetComfyAddress: ResetComfyAddress,
  setComfyModelsFolder: SetComfyModelsFolder,
}
