'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { ServiceClient } = require('../electron/service');

function sseResponse(chunks) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function collect(chunks) {
  const originalFetch = global.fetch;
  let captured;
  global.fetch = async (url, options) => {
    captured = { url, options };
    return sseResponse(chunks);
  };

  try {
    const client = new ServiceClient('http://127.0.0.1:4096', 'secret');
    const events = [];
    for await (const event of client.stream()) events.push(event);
    return { events, captured };
  } finally {
    global.fetch = originalFetch;
  }
}

test('stream parses keep-alive, split chunks, CRLF and multi-line data', async () => {
  const { events, captured } = await collect([
    ': keep-alive\r\n\r\n',
    'data: {"id":1,',
    '"type":"a"}\r\n\r\n',
    'data: {"id":2,\n',
    'data: "type":"b"}\n\n',
  ]);

  assert.deepEqual(events, [
    { id: 1, type: 'a' },
    { id: 2, type: 'b' },
  ]);
  assert.equal(captured.url, 'http://127.0.0.1:4096/api/event');
  assert.equal(
    captured.options.headers.authorization,
    'Basic ' + Buffer.from('opencode:secret', 'utf8').toString('base64'),
  );
});

test('stream flushes a final frame without a trailing blank line', async () => {
  const { events } = await collect([
    'data: {"id":3,"type":"c"}\n\n',
    'data: {"id":4,',
    '"type":"d"}',
  ]);

  assert.deepEqual(events, [
    { id: 3, type: 'c' },
    { id: 4, type: 'd' },
  ]);
});
