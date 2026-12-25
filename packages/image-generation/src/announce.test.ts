import { expect, test } from "bun:test"
import { Effect, Schedule, Stream } from "effect"
import { announceChanges } from "./announce"

test("steady fast changes are announced a few times a second, without falling behind", () => Effect.runPromise(Effect.gen(function* () {
  let made = 0
  let announced = 0
  const changes = Stream.repeatEffectWithSchedule(Effect.sync(() => ++made), Schedule.spaced("5 millis")).pipe(Stream.interruptAfter("900 millis"))
  yield* announceChanges(changes, Effect.sync(() => { announced++ }))
  expect(made).toBeGreaterThan(50)
  expect(announced).toBeGreaterThanOrEqual(3)
  expect(announced).toBeLessThanOrEqual(6)
})))
