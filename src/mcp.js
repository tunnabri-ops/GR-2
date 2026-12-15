'use strict';
/* Minimal MCP stdio server (JSON-RPC 2.0, newline-delimited). */
const readline = require('node:readline');
const gr2 = require('./gr2');

const TOOLS = [
  {
    name: 'record_episode',
    description: 'Record a finished task episode; lessons are extracted automatically.',
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string' },
        steps: { type: 'array', items: { type: 'string' } },
        outcome: { type: 'string', enum: ['success', 'partial', 'failure'] },
        feedback: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['goal'],
    },
  },
  {
    name: 'search_memory',
    description: 'Recall search over past episodes, lessons, and skills.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'find_patterns',
    description: 'Repeated step sequences that are ready to become skills.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'draft_skill',
    description: 'Draft a skill from a pattern id returned by find_patterns.',
    inputSchema: {
      type: 'object',
      properties: { patternId: { type: 'string' }, name: { type: 'string' } },
      required: ['patternId'],
    },
  },
  {
    name: 'growth_report',
    description: 'Success-rate trend, skill counts, level, and nudges.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'nudges',
    description: 'What the learning loop needs attention on next.',
    inputSchema: { type: 'object', properties: {} },
  },
];

function callTool(file, name, args = {}) {
  const store = gr2.loadStore(file);
  switch (name) {
    case 'record_episode': {
      const result = gr2.addEpisode(store, args);
      gr2.saveStore(file, store);
      return result;
    }
    case 'search_memory':
      return gr2.searchMemory(store, args.query || '');
    case 'find_patterns':
      return gr2.findPatterns(store);
    case 'draft_skill': {
      const pattern = gr2.findPatterns(store).find((p) => p.id === args.patternId);
      if (!pattern) throw new Error(`pattern not found: ${args.patternId}`);
      const skill = gr2.draftSkill(store, pattern, { name: args.name });
      gr2.saveStore(file, store);
      return { skill, markdown: gr2.skillMarkdown(skill) };
    }
    case 'growth_report':
      return gr2.growthReport(store);
    case 'nudges':
      return gr2.nudges(store);
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

function handleMessage(file, message) {
  const { id, method, params } = message || {};
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'gr2', version: '1.0.0' },
      },
    };
  }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    try {
      const value = callTool(file, params && params.name, (params && params.arguments) || {});
      return {
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true },
      };
    }
  }
  if (id === undefined || id === null) return null; // notification
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } };
}

function runMcp({ file }) {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const response = handleMessage(file, message);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
}

module.exports = { TOOLS, callTool, handleMessage, runMcp };
