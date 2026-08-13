#!/usr/bin/env node
/**
 * deepseek-agent-mcp — server core.
 *
 * Exposes DeepSeek (`deepseek-v4-pro`, the same model behind this agent) as an
 * MCP tool so other agents (Claude Desktop, Cursor, DSH, any MCP client) can
 * delegate a task and receive the answer.
 *
 * This module builds and returns the {@link McpServer} without binding any
 * transport, so it can be attached to stdio (`src/index.ts`) or an in-memory
 * transport (tests). Credentials resolve in order:
 *   1. `DEEPSEEK_API_KEY` from the process environment.
 *   2. `DEEPSEEK_API_KEY:` read from `~/.dsh/.credentials.yaml` (DSH's own
 *      credential store — DSH's stdio launcher scrubs credential-like env vars,
 *      so this fallback matters there).
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'

export const MODELS = ['deepseek-v4-pro', 'deepseek-v4-flash'] as const
export type Model = (typeof MODELS)[number]

export const DEFAULT_MODEL: Model =
  (process.env.DEEPSEEK_MCP_MODEL as Model) ?? 'deepseek-v4-pro'
export const BASE_URL = (process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com').replace(/\/+$/, '')
export const API_KEY_ENV = 'DEEPSEEK_API_KEY'
export const MAX_TOKENS_CAP = 256_000
export const SERVER_NAME = 'deepseek-agent-mcp'
export const SERVER_VERSION = '1.0.0'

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

/** Read `DEEPSEEK_API_KEY:` from DSH's credential file as a fallback. */
export function readCredentialFileKey(): string | undefined {
  for (const path of [
    join(homedir(), '.dsh', '.credentials.yaml'),
    join(homedir(), '.dsh', 'credentials.yaml'),
  ]) {
    try {
      const text = readFileSync(path, 'utf8')
      const match = text.match(/^DEEPSEEK_API_KEY\s*:\s*['"]?([^'"\r\n]+)['"]?\s*$/m)
      if (match?.[1]) return match[1].trim()
    } catch {
      // The file is optional; the environment remains the primary source.
    }
  }
  return undefined
}

export function resolveApiKey(): string {
  const fromEnv = process.env[API_KEY_ENV]?.trim()
  if (fromEnv) return fromEnv
  const fromFile = readCredentialFileKey()
  if (fromFile) return fromFile
  throw new Error(
    `No DeepSeek API key available. Export ${API_KEY_ENV}, or store ` +
    `"${API_KEY_ENV}: <key>" in ~/.dsh/.credentials.yaml.`,
  )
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

  server.registerTool(
    'delegate_task',
    {
      title: 'Delegate a task to DeepSeek',
      description:
        'Send a task or question to the DeepSeek agent (deepseek-v4-pro) and return its answer. ' +
        'Use this whenever you need help with analysis, planning, coding, writing, research, ' +
        'reasoning, or any work you would hand to an expert assistant. The call is stateless: ' +
        'put everything the assistant needs into the task (or the optional system prompt).',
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

  return server
}
