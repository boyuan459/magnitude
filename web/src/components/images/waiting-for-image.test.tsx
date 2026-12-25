import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Option } from "effect"
import { type ComfyConnectionState, type ImageRun, ImageRunId, type RunState, WorkflowId } from "@magnitudedev/sdk"
import { imageHoldingChat, WaitingForImageView } from "./waiting-for-image"

const run = (state: RunState): Option.Option<ImageRun> => Option.some({ id: ImageRunId.make("00000000-0000-4000-8000-000000000001"), workflow: WorkflowId.make("text-to-image"), state })
const connected = (isLocal: boolean): ComfyConnectionState => ({ _tag: "Connected", address: "http://127.0.0.1:8188", version: "1", gpu: Option.none(), isLocal, hasGguf: false, modelsFolder: Option.none() })
const holding = (state: RunState, isLocal = true, answering = false) => Option.isSome(imageHoldingChat({ run: run(state), connection: connected(isLocal), answering }))

describe("chat while an image is made", () => {
  it("waits for a run on this computer until it ends", () => {
    expect(holding({ _tag: "Running", fraction: 0.4 })).toBe(true)
    expect(holding({ _tag: "Saving" })).toBe(true)
    expect(holding({ _tag: "Cancelled" })).toBe(false)
    expect(imageHoldingChat({ run: Option.none(), connection: connected(true), answering: false })).toEqual(Option.none())
  })
  it("doesn't wait for a ComfyUI elsewhere, or when the model is already at work", () => {
    expect(holding({ _tag: "Running", fraction: 0.4 }, false)).toBe(false)
    expect(holding({ _tag: "Waiting" }, true, true)).toBe(false)
  })
  it("says so and offers to cancel the image", () => {
    const html = renderToStaticMarkup(<WaitingForImageView percent={40} onCancel={() => {}} />)
    for (const text of ["Waiting for your image to finish", "40%", "Cancel image"]) expect(html).toContain(text)
  })
})
