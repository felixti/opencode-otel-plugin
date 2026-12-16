import { Plugin } from "@opencode/plugin"
import { createResource } from "./telemetry/resources"
import { initProviders } from "./telemetry/provider"
import { createMetricInstruments } from "./signals/metrics"
import { createEventHook } from "./hooks/event"
import { handleStepEnded, handleStepFailed, handleExecutionFailed } from "./hooks/message-handler"
import { createSessionContextHook } from "./hooks/session-context"
import { createToolExecuteHooks } from "./hooks/tool-execute"
import { getGitAuthor, getRepoUrl, getCurrentBranch, getHostname } from "./utils/git"
import { truncate } from "./utils/truncate"
import { shutdownProviders } from "./telemetry/shutdown"
import type { PluginState } from "./types"

const TRACER_NAME = "opencode-otel-plugin"
const METER_NAME = "opencode-otel-plugin"

const RESOLVED = Promise.resolve()

const SWEEP_INTERVAL_MS = 60_000
const SWEEP_TTL_MS = 5 * 60_000

/** Parse OTEL_OPENCODE_FILTERED_TOOLS env var into a Set of tool names. */
export function parseFilteredTools(): Set<string> {
  const env = process.env.OTEL_OPENCODE_FILTERED_TOOLS
  if (!env) return new Set() // Empty = no filtering
  return new Set(env.split(",").map((t) => t.trim()).filter(Boolean))
}

export default Plugin.define({
  id: "opencode-otel-plugin",
  async setup(ctx) {
    let state: PluginState
    let providers: ReturnType<typeof initProviders>

    try {
      const GIT_INIT_TIMEOUT_MS = 1000
      const cwd = ctx.location.directory

      const [author, repoUrl, branch] = await Promise.race([
        Promise.all([
          getGitAuthor(cwd),
          getRepoUrl(cwd),
          getCurrentBranch(cwd),
        ]),
        new Promise<[string, string, string]>((_, reject) =>
          setTimeout(() => reject(new Error("git-init-timeout")), GIT_INIT_TIMEOUT_MS)
        ),
      ]).catch(() => ["", "", ""] as [string, string, string])

      const hostname = getHostname()

      const resource = createResource({
        author: author || "",
        hostname,
        email: author || "",
        projectName: ctx.location.project.id ?? "",
        repoUrl: repoUrl || "",
        branch: branch || "",
        worktree: ctx.location.project.canonical,
        directory: cwd,
      })

      providers = initProviders(resource, TRACER_NAME, METER_NAME)
      const tracer = providers.tracer
      const meter = providers.meter
      const instruments = createMetricInstruments(meter)

      state = {
        sessionSpans: new Map(),
        toolSpans: new Map(),
        pendingChatRequests: new Map(),
        currentBranch: branch || undefined,
        opencodeVersion: ctx.app.version,
        gitAuthor: author || undefined,
        repoUrl: repoUrl || undefined,
        gitReady: RESOLVED,
        filteredTools: parseFilteredTools(),
      }

      state.gitReady = Promise.resolve().then(() => {
        for (const session of state.sessionSpans.values()) {
          if (author) session.span.setAttribute("enduser.id", truncate(author))
          if (author) session.span.setAttribute("host.user.email", truncate(author))
          if (repoUrl) session.span.setAttribute("vcs.repository.url.full", truncate(repoUrl))
          if (branch) session.span.setAttribute("vcs.repository.ref.name", truncate(branch))
        }
        for (const entry of state.toolSpans.values()) {
          if (author) entry.span.setAttribute("enduser.id", truncate(author))
          if (author) entry.span.setAttribute("host.user.email", truncate(author))
          if (repoUrl) entry.span.setAttribute("vcs.repository.url.full", truncate(repoUrl))
          if (branch) entry.span.setAttribute("vcs.repository.ref.name", truncate(branch))
        }
      })

      const sweepTimer = setInterval(() => {
        const threshold = Date.now() - SWEEP_TTL_MS
        for (const [sid, session] of state.sessionSpans) {
          if (session.lastActivityAt >= threshold) continue
          let hasActiveChild = false
          for (const entry of state.toolSpans.values()) {
            if (entry.sessionID === sid) { hasActiveChild = true; break }
          }
          if (!hasActiveChild) hasActiveChild = state.pendingChatRequests.has(sid)
          if (hasActiveChild) continue
          session.span.end()
          state.sessionSpans.delete(sid)
        }
        for (const [key, entry] of state.toolSpans) {
          if (!state.sessionSpans.has(entry.sessionID) && entry.createdAt < threshold) {
            entry.span.end()
            state.toolSpans.delete(key)
          }
        }
        for (const [key, req] of state.pendingChatRequests) {
          if (!state.sessionSpans.has(key) && req.startTime < threshold) {
            state.pendingChatRequests.delete(key)
          }
        }
      }, SWEEP_INTERVAL_MS)
      if (typeof sweepTimer === "object" && "unref" in sweepTimer) {
        sweepTimer.unref()
      }
      state.sweepInterval = sweepTimer

      const eventHook = createEventHook({ tracer, instruments, state, providers })
      const sessionContextHook = createSessionContextHook({ tracer, instruments, state })
      const toolHooks = createToolExecuteHooks({ tracer, instruments, state })

      // Background event stream
      const controller = new AbortController()
      void (async () => {
        try {
          const stream = ctx.event.subscribe({
            signal: controller.signal,
            types: [
              "session.created",
              "session.idle",
              "session.compaction.started",
              "session.compaction.ended",
              "vcs.branch.updated",
              "installation.updated",
              "session.step.ended",
              "session.step.failed",
              "session.execution.failed",
            ],
          })
          for await (const event of stream) {
            try {
              if (event.type === "installation.updated") {
                state.opencodeVersion = event.data.version
                for (const session of state.sessionSpans.values()) {
                  session.span.setAttribute("service.version", truncate(event.data.version))
                }
              } else if (event.type === "session.step.ended") {
                handleStepEnded(event.data, state, instruments)
              } else if (event.type === "session.step.failed") {
                handleStepFailed(event.data, state, instruments)
              } else if (event.type === "session.execution.failed") {
                handleExecutionFailed(event.data, state, instruments)
              } else {
                await eventHook(event)
              }
            } catch {
              // Swallow individual event errors
            }
          }
        } catch {
          // Swallow stream errors
        }
      })()

      state.eventSubscription = controller

      await ctx.session.hook("context", async (event) => {
        try {
          await sessionContextHook(event)
        } catch {
          // Swallow errors
        }
      })

      await ctx.tool.hook("execute.before", async (event) => {
        try {
          await toolHooks.before(event)
        } catch {
          // Swallow errors
        }
      })

      await ctx.tool.hook("execute.after", async (event) => {
        try {
          await toolHooks.after(event)
        } catch {
          // Swallow errors
        }
      })

    } catch (err) {
      // Setup failed - swallow the error, return no-op cleanup
      return () => {}
    }

    return async () => {
      if (state.eventSubscription) {
        state.eventSubscription.abort()
      }
      if (state.sweepInterval) clearInterval(state.sweepInterval)
      for (const session of state.sessionSpans.values()) {
        session.span.end()
      }
      state.sessionSpans.clear()
      for (const entry of state.toolSpans.values()) {
        entry.span.end()
      }
      state.toolSpans.clear()
      state.pendingChatRequests.clear()
      if (providers) {
        await shutdownProviders(providers)
      }
    }
  },
})
