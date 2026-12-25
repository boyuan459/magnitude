import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { type GeneratedImage, ImageId, ImageRunId, WorkflowId } from "@magnitudedev/sdk"
import { PictureFieldView, PicturePickerView } from "./picture-field"

const image: GeneratedImage = {
  id: ImageId.make("a-1"), run: ImageRunId.make("00000000-0000-4000-8000-000000000000"), workflow: { id: WorkflowId.make("text-to-image"), name: "Text to image" },
  draft: { graph: {}, settings: [], files: [], output: "9" }, seed: 1, createdAt: 0,
}
const nothing = () => {}
const picker = (options: { images?: ReadonlyArray<GeneratedImage>; isLocal?: boolean; busy?: boolean } = {}) => renderToStaticMarkup(
  <PicturePickerView images={options.images ?? []} isLocal={options.isLocal ?? true} busy={options.busy ?? false} notice={undefined} renderImage={({ id }) => <i>{id}</i>} onFile={nothing} onImage={nothing} />)

describe("Choosing a picture", () => {
  it("asks for one, then shows it", () => {
    expect(renderToStaticMarkup(<PictureFieldView label="Picture" chosen={false} preview={null} onOpen={nothing} />)).toContain("Choose a picture")
    const html = renderToStaticMarkup(<PictureFieldView label="Picture" chosen preview={<i>cat</i>} onOpen={nothing} />)
    expect(html).toContain("cat")
    expect(html).toContain('aria-label="Picture: change it"')
    expect(html).not.toContain("Choose a picture")
  })
  it("offers a file, and images already made", () => {
    const html = picker({ images: [image] })
    expect(html).toContain('type="file"')
    expect(html).toContain("a-1")
    expect(html).toContain('aria-label="Use image 1"')
    expect(picker()).not.toContain("Use image")
    expect(picker({ busy: true })).toContain('disabled=""')
  })
  it("says when the picture leaves this computer", () => {
    expect(picker({ isLocal: false })).toContain("another computer")
    expect(picker()).not.toContain("another computer")
  })
})
