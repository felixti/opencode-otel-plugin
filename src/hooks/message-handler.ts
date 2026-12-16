import type { PluginState } from "../types"
import type { MetricInstruments } from "../signals/metrics"
import { truncate } from "../utils/truncate"

export function handleStepEnded(
  data: any,
  state: PluginState,
  instruments: MetricInstruments,
): void {
  const sessionID = data.sessionID
  if (!sessionID) return

  const session = state.sessionSpans.get(sessionID)
  if (session) session.lastActivityAt = Date.now()
  const chatEntry = state.toolSpans.get(`chat:${sessionID}`)
  const chatReq = state.pendingChatRequests.get(sessionID)
  if (!chatEntry || !chatReq) return

  const tokens = data.tokens

  if (tokens?.input != null) {
    chatEntry.span.setAttribute("gen_ai.usage.input_tokens", tokens.input)
  }
  if (tokens?.output != null) {
    chatEntry.span.setAttribute("gen_ai.usage.output_tokens", tokens.output)
  }
  chatEntry.span.setAttribute("gen_ai.response.model", truncate(chatReq.model))
  if (data.finish) {
    chatEntry.span.setAttribute("gen_ai.response.finish_reasons", [truncate(data.finish)])
  }

  chatEntry.span.end()
  state.toolSpans.delete(`chat:${sessionID}`)

  const durationS = (Date.now() - chatReq.startTime) / 1000
  if (tokens?.input != null) {
    instruments.tokenUsage.record(tokens.input, {
      "gen_ai.operation.name": truncate("chat"),
      "gen_ai.provider.name": truncate(chatReq.provider),
      "gen_ai.request.model": truncate(chatReq.model),
      "gen_ai.token.type": truncate("input"),
      ...(state.gitAuthor ? { "host.user.email": truncate(state.gitAuthor) } : {}),
    })
  }
  if (tokens?.output != null) {
    instruments.tokenUsage.record(tokens.output, {
      "gen_ai.operation.name": truncate("chat"),
      "gen_ai.provider.name": truncate(chatReq.provider),
      "gen_ai.request.model": truncate(chatReq.model),
      "gen_ai.token.type": truncate("output"),
      ...(state.gitAuthor ? { "host.user.email": truncate(state.gitAuthor) } : {}),
    })
  }
  instruments.operationDuration.record(durationS, {
    "gen_ai.operation.name": truncate("chat"),
    "gen_ai.provider.name": truncate(chatReq.provider),
    "gen_ai.request.model": truncate(chatReq.model),
    ...(state.gitAuthor ? { "host.user.email": truncate(state.gitAuthor) } : {}),
  })

  state.pendingChatRequests.delete(sessionID)
}

export function handleStepFailed(
  data: any,
  state: PluginState,
  instruments: MetricInstruments,
): void {
  const sessionID = data.sessionID
  if (!sessionID) return

  const session = state.sessionSpans.get(sessionID)
  if (session) session.lastActivityAt = Date.now()

  const chatEntry = state.toolSpans.get(`chat:${sessionID}`)
  const chatReq = state.pendingChatRequests.get(sessionID)
  if (!chatEntry || !chatReq) return

  const errorType = data.error?.type ?? "UnknownError"
  chatEntry.span.setAttribute("error.type", truncate(errorType))
  chatEntry.span.setStatus({ code: 2, message: truncate(errorType) })
  chatEntry.span.end()
  state.toolSpans.delete(`chat:${sessionID}`)

  const durationS = (Date.now() - chatReq.startTime) / 1000
  instruments.operationDuration.record(durationS, {
    "gen_ai.operation.name": truncate("chat"),
    "gen_ai.provider.name": truncate(chatReq.provider),
    "gen_ai.request.model": truncate(chatReq.model),
    "error.type": truncate(errorType),
    ...(state.gitAuthor ? { "host.user.email": truncate(state.gitAuthor) } : {}),
  })

  state.pendingChatRequests.delete(sessionID)
}

export function handleExecutionFailed(
  data: any,
  state: PluginState,
  instruments: MetricInstruments,
): void {
  const sessionID = data.sessionID
  if (!sessionID) return

  const session = state.sessionSpans.get(sessionID)
  if (session) {
    session.lastActivityAt = Date.now()
    const errorType = data.error?.type ?? "UnknownError"
    session.span.setAttribute("error.type", truncate(errorType))
    session.span.setStatus({ code: 2, message: truncate(errorType) })
  }
}
