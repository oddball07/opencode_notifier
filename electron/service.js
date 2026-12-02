'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const REQUEST_TIMEOUT_MS = 5_000;

function servicePath() {
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
  return path.join(base, 'opencode', 'service.json');
}

async function discoverService() {
  const file = servicePath();
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch {
    throw new Error(`OpenCode service registration not found at ${file}`);
  }

  let info;
  try {
    info = JSON.parse(raw);
  } catch {
    throw new Error(`OpenCode service registration at ${file} is not valid JSON`);
  }

  if (!info || typeof info.url !== 'string' || !info.url) {
    throw new Error(`OpenCode service registration at ${file} has no url`);
  }

  return {
    url: info.url.replace(/\/+$/, ''),
    password: typeof info.password === 'string' && info.password ? info.password : null,
  };
}

function networkError(label, err) {
  const detail = err && err.name === 'TimeoutError'
    ? 'timed out'
    : err && err.name === 'AbortError'
      ? 'aborted'
      : 'network error';
  return new Error(`${label}: ${detail}`);
}

function stripCredentials(url) {
  try {
    const parsed = new URL(url);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return String(url).replace(/\/+$/, '');
  }
}

class ServiceClient {
  constructor(url, password) {
    this.url = stripCredentials(url);
    this.password = password || null;
  }

  headers(extra) {
    const headers = { ...extra };
    if (this.password) {
      headers.authorization = 'Basic ' + Buffer.from(`opencode:${this.password}`, 'utf8').toString('base64');
    }
    return headers;
  }

  async request(route) {
    let res;
    try {
      res = await fetch(this.url + route, {
        headers: this.headers({ accept: 'application/json' }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw networkError(`Request to ${route} failed`, err);
    }

    if (!res.ok) {
      let body = '';
      try {
        body = (await res.text()).replace(/\s+/g, ' ').trim().slice(0, 200);
      } catch {
        // Ignore unreadable error bodies.
      }
      throw new Error(`Request to ${route} returned HTTP ${res.status}${body ? `: ${body}` : ''}`);
    }

    try {
      return await res.json();
    } catch {
      throw new Error(`Request to ${route} returned invalid JSON`);
    }
  }

  // Yields parsed SSE events. Frames use `data:` lines with no `event:` line;
  // keep-alive comments and CRLF are ignored.
  async *stream(signal) {
    let res;
    try {
      res = await fetch(this.url + '/api/event', {
        headers: this.headers({ accept: 'text/event-stream' }),
        signal,
      });
    } catch (err) {
      throw networkError('Event stream connection failed', err);
    }

    if (!res.ok || !res.body) {
      throw new Error(`Event stream returned HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let dataLines = [];

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newline;
        while ((newline = buffer.search(/\r\n|\n|\r/)) !== -1) {
          // A lone trailing \r may be the first half of a CRLF split across chunks.
          if (buffer[newline] === '\r' && newline === buffer.length - 1) break;
          const skip = buffer.startsWith('\r\n', newline) ? 2 : 1;
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + skip);

          if (line === '') {
            if (dataLines.length) {
              const payload = dataLines.join('\n');
              dataLines = [];
              try {
                yield JSON.parse(payload);
              } catch {
                // Ignore malformed frames.
              }
            }
          } else if (line.startsWith(':')) {
            // Keep-alive comment.
          } else if (line.startsWith('data:')) {
            let value = line.slice(5);
            if (value.startsWith(' ')) value = value.slice(1);
            dataLines.push(value);
          }
          // Other SSE fields (event:, id:, retry:) are not used.
        }
      }

      // Stream ended without a trailing blank line: process the last buffered
      // line and flush any accumulated data lines as one frame.
      if (buffer.length) {
        const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
        if (line.startsWith('data:')) {
          let value = line.slice(5);
          if (value.startsWith(' ')) value = value.slice(1);
          dataLines.push(value);
        }
        buffer = '';
      }
      if (dataLines.length) {
        const payload = dataLines.join('\n');
        dataLines = [];
        try {
          yield JSON.parse(payload);
        } catch {
          // Ignore malformed frames.
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // Reader may already be released after abort.
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore release errors.
      }
    }
  }
}

module.exports = { discoverService, servicePath, ServiceClient };
