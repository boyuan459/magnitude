import { expect, test } from "bun:test"
import { Either } from "effect"
import { catalogFiles } from "../catalog"
import { checkWorkflow } from "../check"
import { defaultWorkflows, shippedNodes } from "."

test("every shipped workflow passes the check, and asks for its prompt", () => {
  expect(defaultWorkflows.map(({ id }) => String(id))).toEqual(["text-to-image"])
  for (const { draft } of defaultWorkflows) expect(checkWorkflow(draft, shippedNodes, catalogFiles)).toEqual(Either.right(draft) as never)
})
