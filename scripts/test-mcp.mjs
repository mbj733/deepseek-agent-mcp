// In-process MCP round-trip: exercises the real SDK server+client over an
// InMemoryTransport (no child process / pipes, so it runs inside sandboxes that
// forbid named-pipe stdio). Verifies both tools and one real delegate_task.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createServer } from '../dist/server.js'

const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()

const server = createServer()
const client = new Client({ name: 'test-client', version: '0.0.0' })

await Promise.all([
  client.connect(clientTransport),
  server.connect(serverTransport),
])

const { tools } = await client.listTools()
console.log('TOOLS:', tools.map((t) => t.name).join(', '))
for (const t of tools) {
  console.log(`- ${t.name}:`, JSON.stringify(t.inputSchema ?? null))
}

// Raw-model tool: real API call.
const raw = await client.callTool({
  name: 'delegate_task',
  arguments: { task: 'Reply with exactly: PONG', reasoning_effort: 'off', max_tokens: 64 },
})
console.log('\ndelegate_task isError:', raw.isError ?? false)
for (const item of raw.content) {
  if (item.type === 'text') console.log(item.text)
}

// Full-agent tool: spawns `dsh --profile headless`. In a sandbox that forbids
// spawning piped child processes this returns a clean isError instead of hanging.
const agent = await client.callTool({
  name: 'run_agent_task',
  arguments: {
    task: 'Reply with exactly: HEADLESS_OK and nothing else',
    harness_root: process.env.DEEPSEEK_HARNESS_ROOT ?? 'D:/deepseek-harness',
    timeout_ms: 60_000,
  },
})
console.log('\nrun_agent_task isError:', agent.isError ?? false)
for (const item of agent.content) {
  if (item.type === 'text') console.log(item.text)
}

await client.close()
await server.close()
