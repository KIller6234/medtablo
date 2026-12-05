import { STATUS_CODES } from 'node:http';
import type { Socket } from 'node:net';
import type { FastifyInstance } from 'fastify';

/**
 * Replaces Fastify's default `clientErrorHandler`, which logs the whole error at `trace`: for a
 * parse failure that includes `rawPacket` (the peer's bytes, which can hold cookies or tokens)
 * and the headers. We log the error CODE only. Answers exactly like the default (408 / 431 /
 * 400 with a JSON body), and does nothing for a reset or an already destroyed socket.
 */
export function clientErrorHandler(this: FastifyInstance, err: Error, socket: Socket): void {
  const code = (err as { code?: unknown }).code;
  if (code === 'ECONNRESET' || socket.destroyed) return;
  const status =
    code === 'ERR_HTTP_REQUEST_TIMEOUT' ? 408 : code === 'HPE_HEADER_OVERFLOW' ? 431 : 400;
  const message =
    status === 408
      ? 'Client Timeout'
      : status === 431
        ? 'Exceeded maximum allowed HTTP header size'
        : 'Client Error';
  const body = JSON.stringify({ error: STATUS_CODES[status], message, statusCode: status });
  this.log.trace({ code: typeof code === 'string' ? code : undefined }, 'http client error');
  if (socket.writable) {
    socket.write(
      `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n` +
        `Content-Type: application/json\r\n\r\n${body}`,
    );
  }
  socket.destroy();
}
