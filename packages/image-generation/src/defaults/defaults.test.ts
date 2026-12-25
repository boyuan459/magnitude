import { expect, test } from "bun:test"
import { Either } from "effect"
import { catalogFiles } from "../catalog"
import { applyEdits } from "../edit"
import { checkWorkflow } from "../check"
import { defaultWorkflows, shippedNodes } from "."

test("every shipped workflow passes the check", () => {
  expect(defaultWorkflows.map(({ id }) => String(id))).toEqual(["text-to-image", "edit-image", "upscale"])
  for (const { draft } of defaultWorkflows) expect(checkWorkflow(draft, shippedNodes, catalogFiles)).toEqual(Either.right(draft) as never)
})

test("sharpen and upscale can be added to every shipped workflow and taken out again", () => {
  for (const { draft } of defaultWorkflows) for (const step of ["sharpen", "upscale"] as const) {
    const added = Either.getOrThrow(applyEdits(draft, [{ _tag: "AddStep", step }], shippedNodes, catalogFiles))
    expect(Either.isRight(checkWorkflow(added, shippedNodes, catalogFiles))).toBe(true)
    expect(Either.getOrThrow(applyEdits(added, [{ _tag: "RemoveStep", step }], shippedNodes, catalogFiles))).toEqual(draft)
  }
})
