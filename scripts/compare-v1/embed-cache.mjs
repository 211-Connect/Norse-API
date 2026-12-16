import { createServer } from 'node:http';

const upstream = (
  process.env.EMBEDDING_UPSTREAM ?? process.env.EMBEDDING_BASE_URL
)?.replace(/\/$/, '');
const port = Number(process.env.EMBED_CACHE_PORT ?? 8219);
if (!upstream) {
  console.error('set EMBEDDING_UPSTREAM to the real embedding base URL');
  process.exit(2);
}

const HOP_BY_HOP = ['host', 'connection', 'content-length', 'accept-encoding'];
const answers = new Map();

async function forward(req, body) {
  const headers = Object.fromEntries(
    Object.entries(req.headers).filter(([key]) => !HOP_BY_HOP.includes(key)),
  );
  const res = await fetch(upstream + req.url, {
    method: req.method,
    headers,
    body: body.length ? body : undefined,
  });
  return {
    status: res.status,
    type: res.headers.get('content-type') ?? 'application/json',
    body: Buffer.from(await res.arrayBuffer()),
  };
}

createServer(async (req, res) => {
  try {
    const body = Buffer.concat(await req.toArray());
    const key = `${req.method} ${req.url} ${body.toString('base64')}`;
    if (!answers.has(key)) {
      const pending = forward(req, body);
      answers.set(key, pending);
      pending.then(
        (a) => console.log(`embedding ${answers.size}: ${a.status}`),
        () => {},
      );
      pending.then(
        (answer) => answer.status >= 300 && answers.delete(key),
        () => answers.delete(key),
      );
    }
    const answer = await answers.get(key);
    res
      .writeHead(answer.status, { 'content-type': answer.type })
      .end(answer.body);
  } catch (error) {
    console.error(`embedding upstream failed: ${error.name}`);
    res.writeHead(502).end();
  }
}).listen(port, '127.0.0.1');
