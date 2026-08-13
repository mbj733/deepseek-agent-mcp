#!/usr/bin/env node
/**
 * deepseek-agent-mcp — server core.
 *
 * Exposes the DeepSeek agent to other MCP clients (Claude Desktop, Cursor, DSH,
 * any MCP client) through two tools:
 *
 *   - `delegate_task`   — the raw model (`deepseek-v4-pro`), stateless, no tools.
 *   - `run_agent_task`  — the FULL DSH agent: shell + file read/write/edit +
 *                         subagent + workflow + todo + persistence, operating on
 *                         a real workspace (it can actually change files).
 *
 * This module builds and returns the {@link McpServer} without binding any
 * transport, so it can be attached to stdio (`src/index.ts`) or an in-memory
 * transport (tests).
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { resolveApiKey } from './credentials.js'
import { runAgentTask } from './agent-runner.js'

export const MODELS = ['deepseek-v4-pro', 'deepseek-v4-flash'] as const
export type Model = (typeof MODELS)[number]

export const DEFAULT_MODEL: Model =
  (process.env.DEEPSEEK_MCP_MODEL as Model) ?? 'deepseek-v4-pro'
export const BASE_URL = (process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com').replace(/\/+$/, '')
export const MAX_TOKENS_CAP = 256_000
export const SERVER_NAME = 'deepseek-agent-mcp'
export const SERVER_VERSION = '1.1.0'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatResult {
  content: string
  reasoning: string
  model: string
  usage?: {
    inputTokens?: number
    outputTokens?: number
    reasoningTokens?: number
  }
}

/**
 * One non-streaming chat-completions call. The wire shape mirrors the harness
 * `llm-deepseek` adapter: OpenAI-compatible `/chat/completions`, thinking mode
 * and reasoning effort sent as `{ thinking: { type } }` plus top-level
 * `reasoning_effort` (the `off` effort is represented as `thinking: disabled`).
 */
export async function chatCompletion(options: {
  model: Model
  messages: ChatMessage[]
  reasoningEffort: 'off' | 'high' | 'max'
  maxTokens: number
}): Promise<ChatResult> {
  const apiKey = resolveApiKey()
  const thinking =
    options.reasoningEffort === 'off'
      ? { thinking: { type: 'disabled' as const } }
      : {
          thinking: { type: 'enabled' as const },
          reasoning_effort: options.reasoningEffort,
        }

  const body = {
    model: options.model,
    messages: options.messages,
    stream: false,
    ...thinking,
    max_tokens: options.maxTokens,
  }

  const response = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const parsed = (await response.json()) as { error?: { message?: string } }
      if (parsed?.error?.message) detail = parsed.error.message
    } catch {
      // Keep the HTTP status when the error body is not JSON.
    }
    throw new Error(`DeepSeek API error: ${detail}`)
  }

  const data = (await response.json()) as {
    model?: string
    choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[]
    usage?: {
      prompt_tokens?: number
      completion_tokens?: number
      completion_tokens_details?: { reasoning_tokens?: number }
    }
  }

  const message = data?.choices?.[0]?.message ?? {}
  const content = typeof message.content === 'string' ? message.content : ''
  const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content : ''
  const usage = data?.usage

  return {
    content,
    reasoning,
    model: data?.model ?? options.model,
    usage: usage
      ? {
          inputTokens: usage.prompt_tokens,
          outputTokens: usage.completion_tokens,
          reasoningTokens: usage.completion_tokens_details?.reasoning_tokens,
        }
      : undefined,
  }
}

/** Build the MCP server with its tools registered (transport not yet attached). */
export function createServer(): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  })

  // ---- Tool 1: raw model -------------------------------------------------
  server.registerTool(
    'delegate_task',
    {
      title: 'Delegate a task to the DeepSeek model',
      description:
        'Send a task or question to the raw DeepSeek model (deepseek-v4-pro) and return its answer. ' +
        'Fast and cheap, but has NO tools and cannot touch files. For work that needs a shell, ' +
        'file edits, or sub-agents, use run_agent_task instead. Stateless: put all context into ' +
        'the task (or the optional system prompt).',
      inputSchema: {
        task: z
          .string()
          .min(1)
          .describe('The task or question to delegate. Be specific about the goal, context, and expected output.'),
        system: z
          .string()
          .optional()
          .describe('Optional system instruction: persona, constraints, or output format for this call.'),
        model: z
          .enum(MODELS)
          .default(DEFAULT_MODEL)
          .describe('Which DeepSeek model answers the task.'),
        reasoning_effort: z
          .enum(['off', 'high', 'max'])
          .default('high')
          .describe('Reasoning budget. "off" disables thinking (fastest); "high" and "max" enable the reasoning channel.'),
        max_tokens: z
          .number()
          .int()
          .min(1)
          .max(MAX_TOKENS_CAP)
          .default(8192)
          .describe('Maximum output tokens for the answer (default 8192).'),
      },
    },
    async (args) => {
      const messages: ChatMessage[] = []
      if (args.system) messages.push({ role: 'system', content: args.system })
      messages.push({ role: 'user', content: args.task })

      const result = await chatCompletion({
        model: args.model,
        messages,
        reasoningEffort: args.reasoning_effort,
        maxTokens: args.max_tokens,
      })

      const content: { type: 'text'; text: string }[] = []
      if (result.reasoning) {
        content.push({ type: 'text', text: `[reasoning]\n${result.reasoning}` })
      }
      content.push({ type: 'text', text: result.content })
      if (result.usage) {
        content.push({ type: 'text', text: `[usage] ${JSON.stringify(result.usage)}` })
      }
      return { content }
    },
  )

  // ---- Tool 2: full DSH agent -------------------------------------------
  server.registerTool(
    'run_agent_task',
    {
      title: 'Run the full DSH coding agent in a workspace',
      description:
        'Run a complete DeepSeek Harness coding agent on a task. The agent has a shell, file ' +
        'read/write/edit, sub-agent delegation, workflow, todo, and session persistence — it can ' +
        'actually modify files in the given workspace. This spawns a one-shot `dsh --profile headless` ' +
        'process; it needs a built deepseek-harness checkout (set DEEPSEEK_HARNESS_ROOT, or pass harness_root). ' +
        'Use this for real coding/workspace work; use delegate_task for quick model-only questions.',
      inputSchema: {
        task: z
          .string()
          .min(1)
          .describe('The task for the agent. Be specific: goal, files, acceptance criteria.'),
        workspace: z
          .string()
          .optional()
          .describe('Directory the agent operates on (default: the server process cwd).'),
        harness_root: z
          .string()
          .optional()
          .describe('Path to the deepseek-harness checkout (default: $DEEPSEEK_HARNESS_ROOT).'),
        profile: z
          .enum(['headless'])
          .default('headless')
          .describe('dsh profile to boot (headless = one-shot coding agent).'),
        timeout_ms: z
          .number()
          .int()
          .min(1000)
          .max(3_600_000)
          .default(600_000)
          .describe('Kill the run after this many milliseconds (default 10 minutes).'),
      },
    },
    async (args) => {
      const result = await runAgentTask({
        task: args.task,
        workspace: args.workspace,
        harnessRoot: args.harness_root,
        profile: args.profile,
        timeoutMs: args.timeout_ms,
      })

      const content: { type: 'text'; text: string }[] = []
      if (result.output) content.push({ type: 'text', text: result.output })
      content.push({
        type: 'text',
        text: `[agent] ok=${result.ok} exit=${result.exitCode}${result.timedOut ? ' (timed out)' : ''}` +
          (result.signal ? ` signal=${result.signal}` : ''),
      })
      if (result.stderr) content.push({ type: 'text', text: `[stderr]\n${result.stderr}` })
      return { content, isError: !result.ok }
    },
  )

  return server
}
