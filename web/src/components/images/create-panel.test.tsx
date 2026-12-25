import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Option } from "effect"
import { type ImageModel, type ImageRun, ImageRunId, type ModelFile, type ModelFileState, WorkflowId, type WorkflowView } from "@magnitudedev/sdk"
import { CreatePanelView } from "./create-panel"
import { downloadNotice, generateBlocker, openProblem, runFailureNotice, runProblems } from "./messages"
import { ModelListView } from "./model-list"
import { WorkflowMenuView } from "./workflow-menu"
import { sizeChoices } from "./setting-fields"

const id = WorkflowId.make("text-to-image")
const workflow: WorkflowView = {
  id, name: "Text to image", origin: "Default", edited: false, lastChange: Option.none(), problems: [],
  draft: {
    graph: {}, output: "9", files: [],
    settings: [
      { _tag: "Text", id: "prompt", label: "Prompt", inputs: [], value: "a cat" },
      { _tag: "Size", id: "size", label: "Size", width: [], height: [], value: { width: 1024, height: 1024 } },
      { _tag: "Number", id: "count", label: "Images", inputs: [], min: 1, max: 8, step: 1, value: 4 },
      { _tag: "Seed", id: "seed", label: "Seed", inputs: [], value: null },
    ],
  },
}
const model: ImageModel = {
  id: "z", name: "Z-Image-Turbo", tag: "Text to image", released: Option.some("2025-11"), license: "Apache 2.0", maker: "Alibaba Tongyi", publisher: "Comfy-Org", description: "Fast image model",
  sizes: [
    { id: "full", label: "Full", quality: "Best", bytes: 12_300_000_000, filename: "z.safetensors", page: "https://huggingface.co/z", fit: Option.some("Tight"), needsAddOn: false },
    { id: "int8", label: "Int8", quality: "Very close to full", bytes: 6_200_000_000, filename: "z8.safetensors", page: "https://huggingface.co/z8", fit: Option.some("Fits"), needsAddOn: false },
  ],
}
const file = (state: ModelFileState, fileId = "model"): ModelFile => ({ id: fileId, filename: "z8.safetensors", listed: Option.some({ model: "z", size: "int8", recommended: "int8" }), state })
const ready: ModelFileState = { _tag: "Ready", downloadedHere: true, differentVersion: false }
const missing: ModelFileState = { _tag: "Missing", keptBytes: 0 }
const run = (state: ImageRun["state"]): Option.Option<ImageRun> => Option.some({ id: ImageRunId.make("00000000-0000-4000-8000-000000000000"), workflow: id, state })
const nothing = () => {}

const panel = (options: { blocker?: string; run?: Option.Option<ImageRun> } = {}) => renderToStaticMarkup(
  <CreatePanelView workflow={workflow} blocker={options.blocker} run={options.run ?? Option.none()} notice={undefined} menu={null} models={null}
    onHide={nothing} onSetting={() => Promise.resolve()} onGenerate={nothing} onCancel={nothing} onDismiss={nothing} />)
const list = (files: ReadonlyArray<ModelFile>, isLocal = true) => renderToStaticMarkup(
  <ModelListView files={files} models={[model]} isLocal={isLocal} onDownload={nothing} onCancel={nothing} onChooseSize={nothing} onViewAll={nothing} />)
const menu = (view: WorkflowView) => renderToStaticMarkup(
  <WorkflowMenuView workflow={view} workflows={[view]} onSelect={nothing} onUndo={nothing} onReset={nothing} onImport={nothing} onRename={nothing} onDelete={nothing} />)
const button = (html: string, text: string) => html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${text}`))?.[0] ?? ""

describe("Create image", () => {
  it("says why Generate is off", () => {
    expect(generateBlocker({ connected: false, workflow, files: [file(ready)] })).toContain("Connect ComfyUI")
    expect(generateBlocker({ connected: true, workflow: { ...workflow, problems: ["Your ComfyUI doesn’t have the node X."] }, files: [file(ready)] })).toContain("node X")
    expect(generateBlocker({ connected: true, workflow, files: [file(missing), file(missing, "b"), file(ready, "c")] })).toContain("2 models")
    expect(generateBlocker({ connected: true, workflow, files: [file({ _tag: "NotAvailable" })] })).toContain("z8.safetensors")
    expect(generateBlocker({ connected: true, workflow, files: undefined })).toBeDefined()
    expect(generateBlocker({ connected: true, workflow, files: [file(ready)] })).toBeUndefined()
    const needsPicture: WorkflowView = { ...workflow, draft: { ...workflow.draft, settings: [{ _tag: "Image", id: "picture", label: "Picture", inputs: [], value: null }] } }
    expect(generateBlocker({ connected: true, workflow: needsPicture, files: [] })).toBe("Choose a picture to generate")
    const html = panel({ blocker: "Connect ComfyUI to generate" })
    expect(button(html, "Generate")).toContain('disabled=""')
    expect(html).toContain("Connect ComfyUI to generate")
    expect(button(panel(), "Generate")).not.toContain('disabled=""')
  })
  it("shows the first problem that wasn't dealt with", () => {
    const refused = {}, outOfMemory = {}
    const problems = [{ cause: refused, notice: { title: "The download didn’t start" } }, { cause: outOfMemory, notice: { title: "Out of memory" } }]
    expect(openProblem(problems, new Set())?.cause).toBe(refused)
    expect(openProblem(problems, new Set([refused]))?.cause).toBe(outOfMemory)
    expect(openProblem(problems, new Set([refused, outOfMemory]))).toBeUndefined()
  })
  it("shows a failed run only on the workflow that failed", () => {
    const failed: ImageRun = { id: ImageRunId.make("7c0b2f0e-3f0b-4b4e-9f43-0f4f0c1b8a11"), workflow: WorkflowId.make("mine"), state: { _tag: "Failed", failure: { _tag: "Failed", message: "Bad size" } } }
    expect(runProblems(Option.some(failed), WorkflowId.make("mine"))).toMatchObject([{ notice: { fixable: true, description: "Bad size" } }])
    expect(runProblems(Option.some(failed), WorkflowId.make("text-to-image"))).toEqual([])
  })
  it("asks for a change when the workflow starts from a picture", () => {
    const picture: WorkflowView["draft"]["settings"][number] = { _tag: "Image", id: "picture", label: "Picture", inputs: [], value: null }
    const html = renderToStaticMarkup(<CreatePanelView workflow={{ ...workflow, draft: { ...workflow.draft, settings: [picture, ...workflow.draft.settings] } }} blocker={undefined} run={Option.none()} notice={undefined} menu={null} models={null}
      onHide={nothing} onSetting={() => Promise.resolve()} onGenerate={nothing} onCancel={nothing} onDismiss={nothing} />)
    expect(html).toContain("Describe the change…")
    expect(panel()).toContain("Describe the image…")
  })
  it("names a maker that also publishes its files once", () => {
    const html = renderToStaticMarkup(<ModelListView files={[file(ready)]} models={[{ ...model, publisher: model.maker }]} isLocal onDownload={nothing} onCancel={nothing} onChooseSize={nothing} onViewAll={nothing} />)
    expect(html).toContain("Alibaba Tongyi · Fast image model")
    expect(html).not.toContain("Alibaba Tongyi · Alibaba Tongyi")
  })
  it("offers Cancel while an image is being made", () => {
    const html = panel({ run: run({ _tag: "Running", fraction: 0.45 }) })
    expect(html).toContain("Cancel")
    expect(html).toContain("45%")
    expect(html).not.toContain(">Generate<")
    expect(panel({ run: run({ _tag: "Cancelled" }) })).toContain("Generate")
  })
  it("has an arrow that hides it, and a field for each setting", () => {
    const html = panel()
    expect(html).toContain('aria-label="Hide Create image"')
    expect(html).toContain("a cat")
    for (const label of ["Prompt", "Size", "Images", "Seed"]) expect(html).toContain(`aria-label="${label}"`)
    expect(html).toContain('placeholder="Random"')
  })
  it("lists a size the assistant chose beside the usual ones", () => {
    expect(sizeChoices({ width: 1024, height: 1024 }).filter(({ width, height }) => width === 1024 && height === 1024)).toHaveLength(1)
    expect(sizeChoices({ width: 640, height: 200 })[0]).toEqual({ width: 640, height: 200 })
  })
  it("explains running out of memory by what helps", () => {
    const notice = runFailureNotice({ _tag: "OutOfMemory" })
    expect(notice.title).toContain("memory")
    expect(notice.description).toMatch(/smaller size.*fewer images/)
  })
  it("says how much space a download needs", () => {
    expect(downloadNotice({ _tag: "NotEnoughSpace", neededBytes: 6.2e9, freeBytes: 1e9 }).description).toMatch(/6\.2 GB.*1(\.0)? GB/)
  })
})

describe("the workflow menu", () => {
  it("offers Undo and Reset to default only after a change", () => {
    expect(menu(workflow)).not.toMatch(/Edited|Reset to default|Undo/)
    const edited = menu({ ...workflow, edited: true, lastChange: Option.some({ author: "User", summary: "Changed prompt" }) })
    expect(edited).toContain("Edited")
    expect(edited).toContain("Reset to default")
    expect(edited).toContain("Undo")
  })
})

describe("model rows", () => {
  it("show the model, then its size, then Download", () => {
    const html = list([file(missing)])
    const order = ["Z-Image-Turbo", "Text to image", "Released 11/2025", "Apache 2.0", "Alibaba Tongyi · Comfy-Org · Fast image model", "Int8", "6.2 GB", "Download"]
    const positions = order.map(text => html.indexOf(text))
    expect(positions).not.toContain(-1)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
    expect(html).toContain("0 of 1 ready")
  })
  it("look different in every state", () => {
    const states: ReadonlyArray<ModelFileState> = [
      { _tag: "Unknown" }, ready, { ...ready, differentVersion: true }, missing, { _tag: "Missing", keptBytes: 3_100_000_000 },
      { _tag: "Downloading", receivedBytes: 3_100_000_000, totalBytes: 6_200_000_000 }, { _tag: "Failed", reason: "Network" }, { _tag: "NotAvailable" }, { _tag: "NeedsAddOn" },
    ]
    const looks = states.map(state => list([file(state)]))
    expect(new Set(looks).size).toBe(states.length)
    expect(looks[2]).toContain("different version")
    expect(looks[4]).toContain("Resume")
    expect(looks[5]).toContain("50%")
    expect(looks[8]).toContain("add-on")
    expect(looks[7]).toContain("Not available here")
    expect(list([{ ...file(ready), filename: "mine.safetensors", listed: Option.none() }])).toContain("License unknown")
  })
  it("link to the publisher when ComfyUI is on another computer", () => {
    const html = list([file(missing)], false)
    expect(html).toContain('href="https://huggingface.co/z8"')
    expect(html).not.toContain(">Download<")
  })
  it("put files that need something first and fold a long list", () => {
    const files = [file(ready, "a"), file(ready, "b"), file(ready, "c"), file(ready, "d"), { ...file({ _tag: "NotAvailable" }, "e"), filename: "mine.safetensors", listed: Option.none() }]
    const html = list(files)
    expect(html).toContain("mine.safetensors")
    expect(html).toContain("View all 5")
    expect(html.match(/data-model-row/g)).toHaveLength(3)
    expect(list(files.slice(0, 4))).not.toContain("View all")
  })
})
