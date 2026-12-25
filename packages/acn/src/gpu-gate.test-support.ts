import { Effect, Layer } from "effect"
import { GpuGate, makeGpuGate } from "./gpu-gate"

/** A graphics card no image uses. */
export const FreeGpuGate = Layer.scoped(GpuGate, makeGpuGate({ free: Effect.void }))
