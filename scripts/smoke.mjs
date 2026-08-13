// End-to-end MCP smoke test: spawns the built server over stdio, lists tools,
// and performs one real delegate_task call.
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const here = dirname(fileURLToPath(import.meta.url))
const serverPath = join(here, '..', 'dist', 'server.js')

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  env: { ...process.env },
  stderr: 'inherit',
})
const client = new Client({ name: 'smoke', version: '0.0.0' })

await client.connect(transport)

const { tools } = await client.listTools()
console.log('TOOLS:', tools.map((t) => t.name).join(', '))

const result = await client.callTool({
  name: 'delegate_task',
  arguments: { task: 'Reply with exactly: PONG', reasoning_effort: 'off', max_tokens: 16 },
})
console.log('RESULT:')
for (const item of result.content) {
  if (item.type === 'text') console.log(item.text)
}

await client.close()
