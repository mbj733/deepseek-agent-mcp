#!/usr/bin/env node
/**
 * stdio entry point: bind the server to the universal MCP stdio transport.
 * Run as `node dist/index.js`.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createServer } from './server.js'

const server = createServer()

// Diagnostics go to stderr so they never corrupt the stdio protocol on stdout.
process.on('uncaughtException', (error) => {
  console.error('[deepseek-agent-mcp] uncaught exception:', error)
  process.exit(1)
})

await server.connect(new StdioServerTransport())
