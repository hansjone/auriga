import { createHash } from 'node:crypto';

// Called only after the fixture authenticates the upgrade request.
export function acceptProbe(key, socket, head) {
  const accept = createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' +
      accept +
      '\r\n\r\n',
  );
  // Explicit probes are pings. The idle timer sends unsolicited pongs.
  let data = Buffer.alloc(0);
  function receive(chunk) {
    data = Buffer.concat([data, chunk]);
    while (data.length >= 2) {
      const len = data[1] & 127;
      const ping = data[0] === 0x89;
      if ((!ping && data[0] !== 0x8a) || !(data[1] & 128) || len > 125)
        return socket.destroy();
      if (data.length < 6 + len) return;
      if (ping) {
        const reply = Buffer.from(data.subarray(6, 6 + len));
        for (let i = 0; i < len; i++) reply[i] ^= data[2 + (i % 4)];
        socket.write(Buffer.concat([Buffer.from([0x8a, len]), reply]));
      }
      data = data.subarray(6 + len);
    }
  }
  socket.on('data', receive);
  receive(head);
}
