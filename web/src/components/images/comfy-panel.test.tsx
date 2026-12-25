import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Option } from "effect"
import type { ComfyConnectionState } from "@magnitudedev/sdk"
import { ComfyPanelView, comfyDisconnectionNotice } from "./comfy-panel"

const connected: Extract<ComfyConnectionState, { _tag: "Connected" }> = {
  _tag: "Connected", address: "http://127.0.0.1:8188", version: "0.49.3", isLocal: true, hasGguf: false,
  gpu: Option.some({ name: "NVIDIA GeForce RTX 4080 SUPER", vramBytes: 17_000_000_000 }),
  modelsFolder: Option.some({ path: "/data/models", confirmed: false }),
}
const view = (state: ComfyConnectionState, open: boolean, busy = false) => renderToStaticMarkup(
  <ComfyPanelView state={state} open={open} busy={busy} notice={undefined} onToggle={() => {}} onConnect={() => {}} onReset={() => {}} onChangeFolder={() => {}} />)

describe("ComfyUI panel", () => {
  it("folds to one status line with an arrow that says what it does", () => {
    const html = view(connected, false)
    expect(html).toContain("Connected")
    expect(html).toContain('aria-label="Show ComfyUI details"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain("<input")
  })
  it("shows the address, version, graphics card, memory and models folder when open", () => {
    const html = view(connected, true)
    expect(html).toContain('value="http://127.0.0.1:8188"')
    expect(html).toContain("ComfyUI 0.49.3")
    expect(html).toContain("RTX 4080 SUPER")
    expect(html).toContain("16 GB")
    expect(html).toContain("/data/models")
    expect(html).toContain("Change…")
  })
  it("offers ComfyUI's official download page and the default address", () => {
    const html = view({ _tag: "NotConnected", address: "http://10.0.0.2:8188", reason: "NeverConnected" }, true)
    expect(html).toMatch(/href="https:\/\/www\.comfy\.org\/download"[^>]*target="_blank"/)
    expect(html).toContain("Reset to default address")
    expect(html).not.toContain("Change…")
  })
  it("says what to check for each way connecting fails, and nothing before the first try", () => {
    expect(comfyDisconnectionNotice("NeverConnected")).toBeUndefined()
    expect(comfyDisconnectionNotice("ComfyUnreachable")?.description).toContain("Start ComfyUI")
    expect(comfyDisconnectionNotice("NotComfyUI")?.title).toContain("isn’t ComfyUI")
    expect(comfyDisconnectionNotice("ComfyTimedOut")?.description).toContain("busy")
  })
  it("warns that ComfyUI on another computer has no login, and offers no folder there", () => {
    const html = view({ ...connected, isLocal: false }, true)
    expect(html).toContain("no login")
    expect(html).not.toContain("Change…")
    expect(view(connected, true)).not.toContain("no login")
  })
  it("can't be pressed twice while connecting", () => {
    expect(view(connected, true, true)).toMatch(/<button[^>]*disabled=""[^>]*>Connecting…/)
  })
})
