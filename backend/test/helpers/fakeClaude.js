// Import after chainEnv.js and before anything from src/: a local stand-in
// for the Claude API that answers every call with `claude.reply`.
import { createServer } from 'node:http';

export const claude = { reply: null, calls: 0 };

const server = createServer((req, res) => {
  req.resume();
  claude.calls += 1;
  const [name, input] = claude.reply;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'fake', stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'tool_use', id: 'tu_1', name, input }] }));
}).listen(0); // no host: bound synchronously, so address() works right away
// (no top-level await here — it would let sibling imports load config first)
server.unref();

process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
