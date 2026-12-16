import { hostname } from "node:os"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

async function shellGet(cwd: string, cmd: string, args: string[], fallback: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync(cmd, args, { cwd, timeout: 2000 })
    return stdout.trim() || fallback
  } catch {
    return fallback
  }
}

export async function getGitAuthor(cwd: string): Promise<string> {
  return shellGet(cwd, "git", ["config", "user.email"], "unknown")
}

export async function getRepoUrl(cwd: string): Promise<string> {
  return shellGet(cwd, "git", ["remote", "get-url", "origin"], "unknown")
}

export async function getCurrentBranch(cwd: string): Promise<string> {
  return shellGet(cwd, "git", ["branch", "--show-current"], "unknown")
}

export function getHostname(): string {
  try {
    return hostname() ?? "unknown"
  } catch {
    return "unknown"
  }
}
