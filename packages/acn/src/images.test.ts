import { expect, test } from "bun:test"
import { AcnRpcGroup, Images, RemoteAcnRpcGroup } from "@magnitudedev/acn-protocol"

test("image controls are available on this computer and to signed-in browsers", () => {
  for (const { _tag } of Object.values(Images)) {
    expect(AcnRpcGroup.requests.has(_tag)).toBe(true)
    expect(RemoteAcnRpcGroup.requests.has(_tag)).toBe(true)
  }
})
