import { type BaseCallOptions, type BoundModel, createStreamingFieldParser, createToolCallId, ModelRequestTerminal, type Prompt, type ProviderToolCallId, type ResponseStreamEvent, StreamProviderCorrectnessViolation, type StreamingFieldParser, type ToolCallId, type ToolDefinition } from "@magnitudedev/ai"
import { Effect, Stream } from "effect"

export interface ScriptedTurn {
  readonly text?: string
  readonly calls?: ReadonlyArray<{ readonly name: string; readonly input: unknown }>
  /** Writes the text and then nothing more. */
  readonly hangs?: boolean
}

const call = { provider: "test", model: "test", method: "POST", url: "http://test" } as const

/** A chat model that answers with one turn after another, repeating the last, and remembers what it was asked. */
export const scriptedModel = (...turns: readonly [ScriptedTurn, ...ScriptedTurn[]]) => {
  const asked: Array<{ readonly prompt: Prompt; readonly tools: ReadonlyArray<string> }> = []
  const model: BoundModel<BaseCallOptions> = {
    stream: (prompt, tools: ReadonlyArray<ToolDefinition>) => Effect.sync(() => {
      const { text, calls = [], hangs = false } = turns[Math.min(asked.length, turns.length - 1)]!
      asked.push({ prompt, tools: tools.map(({ name }) => name) })
      const parsers = new Map<ToolCallId, StreamingFieldParser>()
      const events: ResponseStreamEvent[] = text === undefined ? [] : [{ _tag: "message_start" }, { _tag: "message_delta", text }, { _tag: "message_end" }]
      for (const { name, input } of calls) {
        const toolCallId = createToolCallId()
        const ids = { toolCallId, providerToolCallId: toolCallId as string as ProviderToolCallId }
        const parser = createStreamingFieldParser(tools.find(tool => tool.name === name)!.inputSchema) as StreamingFieldParser
        parsers.set(toolCallId, parser)
        events.push({ _tag: "tool_call_start", ...ids, toolName: name })
        for (const event of [...parser.push(JSON.stringify(input)), ...parser.end()]) events.push({ ...event, _tag: `tool_call_${event._tag}`, ...ids } as ResponseStreamEvent)
        if (parser.valid) events.push({ _tag: "tool_call_ready", ...ids })
      }
      const progress = { dataPayloadsDecoded: 1, modelEventsEmitted: 1 }
      const response = { status: 200, headers: [], requestId: null }
      const usage = { _tag: "UsageNotReported", reason: "provider_does_not_report_usage" } as const
      // As the real decoder does when a call doesn't fit its tool.
      const malformed = [...parsers].find(([, parser]) => !parser.valid)
      events.push({ _tag: "stream_end", terminal: malformed === undefined
        ? ModelRequestTerminal.StreamCompleted({ call, response, finishReason: calls.length > 0 ? "tool_calls" : "stop", progress, usage })
        : ModelRequestTerminal.StreamFailed({ usage, cause: new StreamProviderCorrectnessViolation({ call, response, progress, violation: { _tag: "InvalidConstrainedOutput", output: {
          _tag: "InvalidToolInput", toolCallId: malformed[0], providerToolCallId: malformed[0] as string as ProviderToolCallId, toolName: "", issue: malformed[1].validationIssue!,
        } } }) }) })
      return { events: hangs ? Stream.concat(Stream.fromIterable(events.slice(0, -1)), Stream.never) : Stream.fromIterable(events), parsers, logprobs: [], requestId: null }
    }),
  }
  return { model, asked }
}
