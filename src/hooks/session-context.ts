import type { Tracer } from "@opentelemetry/api"
import type { PluginState } from "../types"
import type { MetricInstruments } from "../signals/metrics"
import { startChatSpan } from "../signals/spans"
import { truncate } from "../utils/truncate"

interface SessionContextHookDeps {
  tracer: Tracer
  instruments: MetricInstruments
  state: PluginState
}

export function createSessionContextHook(deps: SessionContextHookDeps) {
  const { tracer, instruments, state } = deps

  return async (event: any) => {
    const modelID = event.model?.id ?? "unknown"
    const providerID = event.model?.providerID ?? "unknown"
    const sessionID = event.sessionID
    const agentName = event.agent || "opencode"

    await state.gitReady
    const session = state.sessionSpans.get(sessionID)
    const span = startChatSpan(tracer, {
      model: modelID,
      provider: providerID,
      sessionID,
      agentName,
      branch: state.currentBranch,
    }, session?.context)

    state.pendingChatRequests.set(sessionID, {
      model: modelID,
      provider: providerID,
      agentName,
      startTime: Date.now(),
    })

    if (session) {
      session.agentName = agentName
      session.span.setAttribute("gen_ai.agent.name", truncate(agentName))
    }

    if (state.gitAuthor) span.setAttribute("enduser.id", truncate(state.gitAuthor))
    if (state.gitAuthor) span.setAttribute("host.user.email", truncate(state.gitAuthor))
    if (state.repoUrl) span.setAttribute("vcs.repository.url.full", truncate(state.repoUrl))

    instruments.requestCount.add(1, {
      "gen_ai.request.model": truncate(modelID),
      "gen_ai.provider.name": truncate(providerID),
      ...(state.gitAuthor ? { "host.user.email": truncate(state.gitAuthor) } : {}),
    })

    if (session) {
      session.requestCount++
      session.lastActivityAt = Date.now()
    }

    state.toolSpans.set(`chat:${sessionID}`, {
      span,
      sessionID,
      createdAt: Date.now(),
    })
  }
}
