import { randomUUID, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { requireValid } from './schema.mjs';
import {
  openSync,
  write,
  fsync,
  closeSync,
  readFileSync,
  unlinkSync,
  existsSync,
  readdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { safePath } from './vault.mjs';
const writeChunk = promisify(write);
const syncFile = promisify(fsync);
const fault = (code) => Object.assign(new Error(code), { code });
export class Streams {
  constructor(broker, directory) {
    this.directory = directory;
    this.broker = broker;
    this.streams = new Map();
    this.uploads = new Map();
    this.pendingWrites = 0;
    this.changed = () => {
      for (const stream of [...this.streams.values()])
        this.end(stream, 'closed');
      for (const upload of this.uploads.values()) this.removeUpload(upload);
      this.uploads.clear();
    };
    broker.on('changed', this.changed);
    this.timer = setInterval(() => {
      for (const stream of [...this.streams.values()])
        if (
          performance.now() - stream.touched >= 30000 ||
          stream.until <= performance.now()
        ) {
          // A subscribed network stream with unused credit
          // and a pending reader is legitimately idle between signed HEADs.
          // Never exempt ordinary streams, blocked peers or absolute expiry.
          if (
            !stream.terminal &&
            stream.until > performance.now() &&
            stream.listener &&
            stream.reply &&
            stream.credit > 0 &&
            !stream.queued.length &&
            stream.networkAlive?.()
          )
            continue;
          if (stream.terminal) this.streams.delete(stream.id);
          else this.end(stream, 'error', 'common.unavailable');
        }
      for (const [id, upload] of this.uploads)
        if (upload.until <= performance.now()) {
          this.removeUpload(upload);
          this.uploads.delete(id);
        }
    }, 1000);
    this.timer.unref();
    if (directory)
      for (const name of readdirSync(directory))
        if (/^[0-9a-f-]{36}\.upload$/.test(name))
          unlinkSync(safePath(join(directory, name)));
  }
  create(context, owner, cancel = () => {}, upload = false) {
    if (this.streams.size >= 16) throw fault('common.rate_limited');
    const stream = {
      id: randomUUID(),
      context,
      owner,
      credit: 0,
      queued: [],
      queuedBytes: 0,
      sequence: 0,
      touched: performance.now(),
      until: performance.now() + (upload ? 300000 : 86400000),
      cancel,
      upload,
    };
    this.streams.set(stream.id, stream);
    return stream;
  }
  get(id, owner) {
    const stream = this.streams.get(id);
    if (!stream || stream.owner !== owner) throw fault('common.forbidden');
    this.broker.assert(stream.context);
    return stream;
  }
  event(stream, type, extra = {}) {
    const event = requireValid('ShellAuthStreamEvent', {
      streamId: stream.id,
      shellEpoch: stream.context.epoch,
      revision: stream.context.revision,
      sequence: stream.sequence++,
      type,
      ...extra,
    });
    return event;
  }
  sendEvent(stream, event, bytes) {
    stream.credit -= bytes;
    if (bytes) stream.touched = performance.now();
    stream.reply?.(event);
    stream.reply = undefined;
    stream.listener(event);
  }
  deliver(stream, event, bytes = 0) {
    if (
      stream.listener &&
      !stream.queued.length &&
      (!stream.networkAlive || stream.reply || stream.credit >= 65536) &&
      (bytes === 0 || stream.credit >= bytes)
    ) {
      this.sendEvent(stream, event, bytes);
      return;
    }
    if (stream.queuedBytes + bytes > 1048576 || stream.queued.length >= 256) {
      this.end(stream, 'error', 'common.rate_limited');
      return;
    }
    stream.queued.push({ event, bytes });
    stream.queuedBytes += bytes;
  }
  push(stream, bytes) {
    if (!this.streams.has(stream.id) || stream.terminal) return;
    this.broker.assert(stream.context);
    for (let offset = 0; offset < bytes.length; offset += 65536) {
      if (stream.terminal) return;
      const chunk = bytes.subarray(offset, offset + 65536);
      this.deliver(
        stream,
        this.event(stream, 'data', { data: chunk.toString('base64') }),
        chunk.length,
      );
    }
  }
  flush(stream) {
    while (stream.listener && stream.queued.length) {
      // A network reader with a single-frame window replenishes one event
      // per reply. Preserve multi-frame grants while a full frame fits.
      if (stream.networkAlive && !stream.reply && stream.credit < 65536) break;
      const head = stream.queued[0];
      if (head.bytes > stream.credit) break;
      stream.queued.shift();
      stream.queuedBytes -= head.bytes;
      this.sendEvent(stream, head.event, head.bytes);
    }
    if (!stream.queued.length) {
      stream.drain?.();
      stream.drain = undefined;
    }
    if (stream.terminal && !stream.queued.length && stream.listener) {
      stream.listener(stream.terminal);
      stream.terminal = undefined;
      this.streams.delete(stream.id);
    }
  }
  subscribe(command, owner, listener) {
    requireValid('ShellAuthStreamSubscription', command);
    const stream = this.get(command.streamId, owner);
    if (
      command.shellEpoch !== stream.context.epoch ||
      command.expectedRevision !== stream.context.revision ||
      stream.listener
    )
      throw fault('common.conflict');
    stream.listener = listener;
    stream.touched = performance.now();
    this.flush(stream);
    return () => this.end(stream, 'closed');
  }
  end(stream, type, code) {
    if (!this.streams.has(stream.id) || stream.terminal || stream.ending)
      return;
    stream.ending = true;
    stream.cancel();
    stream.drain?.();
    stream.drain = undefined;
    if (stream.upload && type !== 'end') {
      const upload = this.uploads.get(stream.uploadId);
      if (upload) this.removeUpload(upload);
      this.uploads.delete(stream.uploadId);
    }
    const event = this.event(
      stream,
      type,
      code
        ? { code, error: { code, retryable: code === 'common.unavailable' } }
        : {},
    );
    stream.reply?.(event);
    stream.reply = undefined;
    if (type === 'end' && stream.queued.length) {
      stream.terminal = event;
      return;
    }
    stream.queued = [];
    stream.queuedBytes = 0;
    if (stream.listener) {
      stream.listener(event);
      this.streams.delete(stream.id);
    } else {
      stream.terminal = event;
    }
    return event;
  }
  async waitDrain(stream) {
    if (stream.queued.length && !stream.terminal)
      await new Promise((resolve) => {
        stream.drain = resolve;
      });
    if (stream.terminal || !this.streams.has(stream.id))
      throw fault('common.unavailable');
  }
  command(command, owner) {
    requireValid('ShellAuthStreamCommand', command);
    const stream = this.get(command.streamId, owner);
    if (
      command.shellEpoch !== stream.context.epoch ||
      command.expectedRevision !== stream.context.revision
    )
      throw fault('common.conflict');
    stream.touched = performance.now();
    if (command.action === 'cancel' || command.action === 'close')
      return this.end(stream, 'closed');
    if (command.action === 'credit') {
      if (stream.credit + command.creditBytes > 1048576) {
        this.end(stream, 'error', 'common.rate_limited');
        throw fault('common.rate_limited');
      }
      if (stream.reply) throw fault('common.conflict');
      const response = new Promise((resolve) => {
        stream.reply = resolve;
      });
      stream.credit += command.creditBytes;
      this.flush(stream);
      return response;
    }
    const upload = this.uploads.get(stream.uploadId);
    const bytes = Buffer.from(command.data, 'base64');
    if (
      !upload ||
      upload.writing ||
      upload.finished ||
      bytes.length > 65536 ||
      bytes.toString('base64') !== command.data ||
      command.sequence !== upload.next ||
      upload.received + bytes.length > upload.sizeBytes
    ) {
      this.end(stream, 'error', 'common.validation_failed');
      throw fault('common.validation_failed');
    }
    if (this.pendingWrites >= 16) {
      this.end(stream, 'error', 'common.rate_limited');
      throw fault('common.rate_limited');
    }
    return this.writeUpload(upload, bytes);
  }
  async writeUpload(upload, bytes) {
    const { stream } = upload;
    upload.writing = true;
    this.pendingWrites++;
    try {
      // Pin the checked path before yielding. A cancelled write must never
      // recreate its staging file or publish an acknowledgement after logout.
      const fd = openSync(safePath(upload.file), 'r+');
      try {
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesWritten } = await writeChunk(
            fd,
            bytes,
            offset,
            bytes.length - offset,
            upload.received + offset,
          );
          if (!bytesWritten) throw fault('common.unavailable');
          offset += bytesWritten;
        }
        await syncFile(fd);
      } finally {
        closeSync(fd);
      }
      if (stream.ending || upload.until <= performance.now())
        throw fault('common.unavailable');
      this.broker.assert(stream.context);
      const event = this.event(stream, 'upload_ack', {
        ackSequence: upload.next,
        creditBytes: bytes.length,
      });
      upload.received += bytes.length;
      upload.next++;
      this.deliver(stream, event);
      return event;
    } catch (error) {
      this.end(stream, 'error', 'common.unavailable');
      throw error;
    } finally {
      upload.writing = false;
      this.pendingWrites--;
    }
  }
  openUpload(input, context, owner) {
    if (!this.directory) throw fault('common.unavailable');
    // Catalog uploads keep manifest + archive refs concurrently; match Edge catalog framing budget.
    if (
      [...this.uploads.values()].reduce((total, u) => total + u.sizeBytes, 0) +
        input.sizeBytes >
      536870912 + 262144
    )
      throw fault('common.rate_limited');
    const stream = this.create(context, owner, () => {}, true),
      uploadId = randomUUID();
    const file = safePath(join(this.directory, uploadId + '.upload'));
    const fd = openSync(file, 'wx', 0o600);
    closeSync(fd);
    stream.uploadId = uploadId;
    this.uploads.set(uploadId, {
      ...input,
      context,
      owner,
      stream,
      file,
      received: 0,
      next: 0,
      finished: false,
      until: performance.now() + 300000,
    });
    return {
      statusCode: 200,
      body: {
        uploadId,
        streamId: stream.id,
        maxChunkBytes: 65536,
        creditBytes: 1048576,
      },
    };
  }
  finishUpload(id, context, owner) {
    const upload = this.uploads.get(id);
    if (
      !upload ||
      upload.owner !== owner ||
      upload.finished ||
      upload.until <= performance.now() ||
      upload.context.epoch !== context.epoch ||
      upload.context.revision !== context.revision
    )
      throw fault('common.forbidden');
    if (upload.writing) throw fault('common.conflict');
    const bytes = readFileSync(safePath(upload.file));
    if (
      bytes.length !== upload.sizeBytes ||
      createHash('sha256').update(bytes).digest('hex') !== upload.sha256
    ) {
      this.end(upload.stream, 'error', 'resource.digest_mismatch');
      throw fault('resource.digest_mismatch');
    }
    upload.finished = true;
    this.end(upload.stream, 'end');
    return {
      statusCode: 200,
      body: {
        uploadId: id,
        sizeBytes: upload.sizeBytes,
        sha256: upload.sha256,
      },
    };
  }
  consume(reference, context, owner) {
    const upload = this.uploads.get(reference.uploadId);
    if (
      !upload ||
      !upload.finished ||
      upload.owner !== owner ||
      upload.until <= performance.now() ||
      upload.context.epoch !== context.epoch ||
      upload.context.revision !== context.revision ||
      reference.sha256 !== upload.sha256 ||
      reference.sizeBytes !== upload.sizeBytes
    )
      throw fault('common.forbidden');
    const bytes = readFileSync(safePath(upload.file));
    if (
      bytes.length !== upload.sizeBytes ||
      createHash('sha256').update(bytes).digest('hex') !== upload.sha256
    )
      throw fault('resource.digest_mismatch');
    this.uploads.delete(reference.uploadId);
    this.removeUpload(upload);
    return { bytes, mediaType: upload.mediaType };
  }
  removeUpload(upload) {
    if (upload.file && existsSync(upload.file))
      unlinkSync(safePath(upload.file));
  }
  close() {
    clearInterval(this.timer);
    this.changed();
    this.broker.off('changed', this.changed);
    this.streams.clear();
  }
}
