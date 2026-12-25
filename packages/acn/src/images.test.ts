import { expect, test } from "vitest"
import { Effect, Option, Schedule, Stream } from "effect"
import { AcnRpcGroup, Images, RemoteAcnRpcGroup } from "@magnitudedev/acn-protocol"
import { done, model, newChat, payload, serviceFixture, text } from "./chat/chat.test-support"
import { ChatService } from "./chat/service"
import { lastChatModel } from "./images"

test("image controls are available on this computer and to signed-in browsers", () => {
  for (const { _tag } of Object.values(Images)) {
    expect(AcnRpcGroup.requests.has(_tag)).toBe(true)
    expect(RemoteAcnRpcGroup.requests.has(_tag)).toBe(true)
  }
})

test("Chat’s last model is that of the latest chat with an answer", async () => {
  const { run } = await Effect.runPromise(serviceFixture(() => Stream.make(text("Hello"), done())))
  await run(Effect.gen(function* () {
    const chats = yield* ChatService
    expect(yield* lastChatModel(chats)).toEqual(Option.none())
    yield* chats.start(payload(newChat()))
    yield* lastChatModel(chats).pipe(Effect.repeat({ until: Option.isSome, schedule: Schedule.spaced("10 millis") }), Effect.timeout("3 seconds"))
    expect(yield* lastChatModel(chats)).toEqual(Option.some(model))
  }))
})
