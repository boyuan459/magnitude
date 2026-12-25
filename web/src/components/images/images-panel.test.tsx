import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Option } from "effect"
import { ImageId, ImageRunId, type GeneratedImage, WorkflowId, type WorkflowDraft } from "@magnitudedev/sdk"
import { ImageActionsView, ImagesPanelView, latestRun, settingsToReuse } from "./images-panel"

const draft: WorkflowDraft = { graph: {}, output: "9", files: [{ _tag: "Listed", id: "model", at: { node: "1", input: "x" }, model: "z", size: "int8" }], settings: [
  { _tag: "Text", id: "prompt", label: "Prompt", inputs: [], value: "a cat" }, { _tag: "Seed", id: "seed", label: "Seed", inputs: [], value: null }, { _tag: "Toggle", id: "gone", label: "Gone", inputs: [], value: true },
] }
const run = (digit: string) => ImageRunId.make(`00000000-0000-4000-8000-00000000000${digit}`)
const image = (id: string, of: string): GeneratedImage => ({ id: ImageId.make(id), run: run(of), workflow: { id: WorkflowId.make("text-to-image"), name: "Text to image" }, draft, seed: 42, createdAt: 1 })
const view = (images: ReadonlyArray<GeneratedImage>) => renderToStaticMarkup(
  <ImagesPanelView images={images} total={images.length} selected={images[0]} progress={Option.none()} notice={undefined} renderImage={({ id }) => <img alt={id} />}
    actions={<ImageActionsView source="data:image/png;base64,AA==" filename="a.png" onReuse={() => {}} onDelete={() => {}} />} onSelect={() => {}} onOpen={() => {}} />)

describe("Images", () => {
  it("starts empty, without actions", () => {
    const html = view([])
    expect(html).toContain("Your images will appear here")
    expect(html).not.toContain("Delete")
  })
  it("shows the newest run's images and what can be done with one", () => {
    const images = [image("b-2", "2"), image("b-1", "2"), image("a-1", "1")]
    expect(latestRun(images).map(({ id }) => String(id))).toEqual(["b-2", "b-1"])
    const html = view(latestRun(images))
    for (const action of ["Save", "Use these settings", "Delete"]) expect(html).toContain(action)
  })
  it("reuses the settings and seed that the workflow still has", () => {
    const current: WorkflowDraft = { ...draft, settings: draft.settings.filter(({ id }) => id !== "gone") }
    expect(settingsToReuse(image("a-1", "1"), current)).toEqual([
      { _tag: "SetSetting", setting: "prompt", value: "a cat" }, { _tag: "SetSetting", setting: "seed", value: 42 }, { _tag: "SetModel", file: "model", model: "z", size: "int8" },
    ])
  })
})
