/**
 * Credential resolution shared by both tools (raw model + full agent).
 *
 * Order:
 *   1. `DEEPSEEK_API_KEY` from the process environment.
 *   2. `DEEPSEEK_API_KEY:` read from `~/.dsh/.credentials.yaml` (DSH's own
 *      credential store). This matters because DSH's stdio MCP launcher scrubs
 *      credential-looking environment variables.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const API_KEY_ENV = 'DEEPSEEK_API_KEY'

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
