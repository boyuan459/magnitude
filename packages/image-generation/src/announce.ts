import { Effect, Stream } from "effect"

/** Runs `announce` after changes, at most four times a second. Changes in between count as one. */
export const announceChanges = <A, E, R>(changes: Stream.Stream<A, E, R>, announce: Effect.Effect<void>): Effect.Effect<void, E, R> =>
  changes.pipe(Stream.buffer({ capacity: 1, strategy: "sliding" }), Stream.runForEach(() => Effect.zipRight(announce, Effect.sleep("250 millis"))))
