import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ImportView, workflowNameOf } from "./import-dialog"
import { importFaultNotice } from "./messages"

const view = (props: Partial<Parameters<typeof ImportView>[0]> = {}) => renderToStaticMarkup(<ImportView notice={undefined} busy={false} onFile={() => {}} {...props} />)

describe("importing a workflow", () => {
  it("asks for a JSON file and says what kind", () => {
    const html = view()
    expect(html).toContain('type="file"')
    expect(html).toContain("API format")
  })
  it("explains how to export the API format when it gets the ordinary one", () => {
    const notice = importFaultNotice({ _tag: "OrdinaryFormat" })
    expect(notice.description).toContain("Export (API)")
    expect(view({ notice })).toContain("Export (API)")
  })
  it("names the file that points outside the models folder", () =>
    expect(importFaultNotice({ _tag: "UnsafeFileName", filename: "../x.safetensors" }).description).toContain("../x.safetensors"))
  it("calls the workflow after its file", () => {
    expect(workflowNameOf("Portrait lighting.json")).toBe("Portrait lighting")
    expect(workflowNameOf(".json")).toBe("Imported workflow")
    expect(workflowNameOf(`${"x".repeat(200)}.json`)).toHaveLength(80)
  })
})
