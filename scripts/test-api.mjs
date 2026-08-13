// Direct smoke test of the DeepSeek API call (no MCP transport involved).
// Verifies: API key resolution, endpoint, model name, thinking params, and
// that the non-streaming response shape is parsed as the server expects.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function key() {
  const env = process.env.DEEPSEEK_API_KEY?.trim()
  if (env) return env
  try {
    const text = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    const m = text.match(/^DEEPSEEK_API_KEY\s*:\s*['"]?([^'"\r\n]+)['"]?\s*$/m)
    if (m?.[1]) return m[1].trim()
  } catch {}
  throw new Error('No DEEPSEEK_API_KEY found')
}

const baseURL = (process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com').replace(/\/+$/, '')
const model = process.env.DEEPSEEK_MCP_MODEL ?? 'deepseek-v4-pro'

const response = await fetch(`${baseURL}/chat/completions`, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${key()}`,
    'content-type': 'application/json',
  },
  body: JSON.stringify({
    model,
    messages: [{ role: 'user', content: 'Reply with exactly: PONG' }],
    stream: false,
    thinking: { type: 'enabled' },
    reasoning_effort: 'high',
    max_tokens: 16,
  }),
})

if (!response.ok) {
  const text = await response.text()
  console.error(`HTTP ${response.status}: ${text}`)
  process.exit(1)
}

const data = await response.json()
const message = data?.choices?.[0]?.message ?? {}
console.log('model:', data.model)
console.log('content:', message.content)
console.log('reasoning_content length:', typeof message.reasoning_content === 'string' ? message.reasoning_content.length : 0)
console.log('usage:', JSON.stringify(data.usage))
