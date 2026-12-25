import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ImageId, ImageRunId, type GeneratedImage, WorkflowId } from "@magnitudedev/sdk"
import { HistoryView, IMAGES_PER_PAGE, historyPage } from "./history-dialog"

const image = (index: number): GeneratedImage => ({
  id: ImageId.make(`image-${index}`), run: ImageRunId.make("00000000-0000-4000-8000-000000000001"), workflow: { id: WorkflowId.make("text-to-image"), name: "Text to image" },
  draft: { graph: {}, output: "9", files: [], settings: [] }, seed: 42, createdAt: 1,
})
const view = (page: number, total: number) => renderToStaticMarkup(
  <HistoryView images={Array.from({ length: Math.min(IMAGES_PER_PAGE, total) }, (_, index) => image(index))} total={total} page={page}
    renderImage={({ id }) => <img alt={id} />} onPage={() => {}} onPick={() => {}} />)
const disabled = (html: string, name: string) => new RegExp(`<button[^>]*disabled=""[^>]*>${name}`).test(html)

describe("earlier images", () => {
  it("come in pages instead of scrolling", () => {
    const html = view(0, 30)
    expect(html).toContain("1–12 of 30")
    expect(html).not.toMatch(/overflow-(y-)?(auto|scroll)/)
    expect([disabled(html, "Newer"), disabled(html, "Older")]).toEqual([true, false])
    expect(view(2, 30)).toContain("25–30 of 30")
    expect([disabled(view(2, 30), "Newer"), disabled(view(2, 30), "Older")]).toEqual([false, true])
  })
  it("need no page buttons when they fit on one", () => expect(view(0, 12)).not.toContain("Older"))
  it("go back a page when the last image on it was deleted", () => {
    expect(historyPage(2, 24)).toBe(1)
    expect(historyPage(0, 0)).toBe(0)
  })
})
