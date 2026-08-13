// In-process MCP round-trip: exercises the real SDK server+client over an
// InMemoryTransport (no child process / pipes, so it runs inside sandboxes that
// forbid named-pipe stdio). Verifies tool registration + one real delegate_task.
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
const tool = tools.find((t) => t.name === 'delegate_task')
console.log('inputSchema:', JSON.stringify(tool?.inputSchema ?? null))

const result = await client.callTool({
  name: 'delegate_task',
  arguments: { task: 'Reply with exactly: PONG', reasoning_effort: 'off', max_tokens: 64 },
})
console.log('isError:', result.isError ?? false)
for (const item of result.content) {
  if (item.type === 'text') console.log('--- text ---\n' + item.text)
}

await client.close()
await server.close()
