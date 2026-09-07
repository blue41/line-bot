'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { TOOLS, isStockAgentTool, run } = require('../lib/tools/stockAgentTools');

test('exposes exactly the two stock-agent tools, both strict with named inputs', () => {
  const names = TOOLS.map((t) => t.name).sort();
  assert.deepEqual(names, ['stock_agent_overview', 'stock_agent_read']);
  for (const tool of TOOLS) {
    assert.equal(tool.strict, true, `${tool.name} should be strict`);
    assert.equal(tool.input_schema.additionalProperties, false);
  }
});

test('isStockAgentTool only recognizes this bucket\'s own tools', () => {
  assert.equal(isStockAgentTool('stock_agent_overview'), true);
  assert.equal(isStockAgentTool('stock_agent_read'), true);
  assert.equal(isStockAgentTool('web_search'), false);
  assert.equal(isStockAgentTool('something_else'), false);
});

test('run() rejects an unrecognized tool name as a tool_result error, not a throw', async () => {
  const result = await run({ id: 't1', name: 'not_a_real_tool', input: {} });
  assert.equal(result.type, 'tool_result');
  assert.equal(result.tool_use_id, 't1');
  assert.equal(result.is_error, true);
  assert.match(result.content, /unknown/i);
});

test('run() never throws even when input is malformed', async () => {
  // stock_agent_read with no path — stockAgent.get() will fail on the
  // allowlist check; run() must still resolve to a tool_result, not reject.
  const result = await run({ id: 't2', name: 'stock_agent_read', input: {} });
  assert.equal(result.type, 'tool_result');
  assert.equal(result.is_error, true);
});
