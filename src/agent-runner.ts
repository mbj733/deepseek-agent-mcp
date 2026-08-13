/**
 * Full DSH agent runner: spawns the `dsh --profile headless "<task>"` one-shot
 * CLI, which boots the complete coding agent (bash/pwsh shell, file read/write/
 * edit, subagent delegation, workflow, todo, JSONL persistence) in a workspace
 * and prints the final assistant text on stdout.
 *
 * This gives other MCP clients the *full* DSH agent — tools and workspace
 * writes included — not just the raw model.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { API_KEY_ENV, resolveApiKey } from './credentials.js'

export interface AgentRunOptions {
  /** The task text handed to the agent. */
  task: string
  /** Working directory the agent operates on (absolute or relative to the server cwd). */
  workspace?: string
  /** Path to the deepseek-harness checkout (defaults to $DEEPSEEK_HARNESS_ROOT). */
  harnessRoot?: string
  /** Override the dsh bin path (defaults to `<harnessRoot>/apps/cli/lib/bin.js`). */
  bin?: string
  /** Profile to boot (default `headless`). */
  profile?: string
  /** Kill the run after this many milliseconds (default 10 minutes). */
  timeoutMs?: number
}

export interface AgentRunResult {
  ok: boolean
  exitCode: number | null
  /** Final assistant text (stdout, trimmed). */
  output: string
  /** stderr from the CLI, useful for diagnosis. */
  stderr: string
  /** True when the run exceeded the timeout and was killed. */
  timedOut: boolean
  /** Process signal that ended the run, if any. */
  signal: string | null
}

function resolveBin(options: AgentRunOptions): string {
  if (options.bin) return resolve(options.bin)
  const root = options.harnessRoot ?? process.env.DEEPSEEK_HARNESS_ROOT
  if (!root) {
    throw new Error(
      'No harness checkout path. Set DEEPSEEK_HARNESS_ROOT, or pass `harness_root` to run_agent_task.',
    )
  }
  const bin = resolve(root, 'apps', 'cli', 'lib', 'bin.js')
  if (!existsSync(bin)) {
    throw new Error(`dsh bin not found: ${bin} (is the checkout built? run "pnpm build" there).`)
  }
  return bin
}

export function runAgentTask(options: AgentRunOptions): Promise<AgentRunResult> {
  const bin = resolveBin(options)
  const workspace = resolve(options.workspace ?? process.cwd())
  const profile = options.profile ?? 'headless'
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000

  // Inherit the host environment (DSH_HOME, shell config, model settings), then
  // make sure the DeepSeek credential is present even when the MCP launcher
  // scrubbed credential-looking vars (DSH does this for stdio MCP servers).
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (!env[API_KEY_ENV]) env[API_KEY_ENV] = resolveApiKey()

  return new Promise<AgentRunResult>((resolveResult) => {
    const child = spawn(process.execPath, [bin, '--profile', profile, options.task], {
      cwd: workspace,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)

    child.stdout.on('data', (chunk) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString() })

    const settle = (ok: boolean, exitCode: number | null, signal: string | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveResult({
        ok,
        exitCode,
        output: stdout.trim(),
        stderr: stderr.trim(),
        timedOut,
        signal,
      })
    }

    child.on('error', (error) => {
      stderr += `\nspawn error: ${error.message}`
      settle(false, null, null)
    })
    child.on('exit', (code, signal) => {
      settle(code === 0, code, signal)
    })
  })
}
