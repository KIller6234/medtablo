import { createServer } from 'node:http';
import { hello } from './hello.js';

// Placeholder until task 1.3 (Fastify).
const port = Number(process.env.PORT ?? 3000);
createServer((_req, res) => {
  res.setHeader('content-type', 'text/plain; charset=utf-8');
  res.end(hello());
}).listen(port, () => {
  console.log(`server listening on :${port}`);
});
