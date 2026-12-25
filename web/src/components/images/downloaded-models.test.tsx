import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { DownloadedModel } from "@magnitudedev/sdk"
import { DownloadedModelsView, deleteWarning } from "./downloaded-models"

const model: DownloadedModel = { model: "z", size: "int8", name: "Z-Image-Turbo", label: "Int8", bytes: 6_200_000_000, path: "/comfy/models/diffusion_models/z.safetensors", usedBy: ["Text to image"] }
const view = (models: ReadonlyArray<DownloadedModel>) => renderToStaticMarkup(<DownloadedModelsView models={models} notice={undefined} onDelete={() => {}} />)

describe("image models on the Models page", () => {
  it("shows each downloaded model with its size, place and Delete", () => {
    const html = view([model])
    for (const text of ["Image models", "Z-Image-Turbo", "Int8", "6.2 GB", "/comfy/models/diffusion_models/z.safetensors", 'aria-label="Delete Z-Image-Turbo, Int8"']) expect(html).toContain(text)
  })
  it("isn't there without any", () => expect(view([])).toBe(""))
  it("warns that the user's own ComfyUI workflows may use the file, and names Magnitude's", () => {
    expect(deleteWarning(model)).toMatch(/Text to image.*your own ComfyUI workflows/)
    expect(deleteWarning({ ...model, usedBy: [] })).toMatch(/^Your own ComfyUI workflows/)
  })
})
