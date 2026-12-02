export function streamFinished(event) {
  return ['end', 'closed', 'error'].includes(event?.type);
}

// A stream can already have ended when subscribe flushes its buffered events.
export function trackStream(streams, command, owner, deliver, forget) {
  let finished = false;
  const stop = streams.subscribe(command, owner, (event) => {
    if (finished) return;
    finished = streamFinished(event);
    if (finished) forget();
    deliver(event, !finished);
  });
  return finished ? undefined : stop;
}

export function listenForStream(pending, requestId, listener) {
  return (reply) => {
    const event = reply?.body;
    if (!event || streamFinished(event)) pending.delete(requestId);
    listener(event ?? null);
  };
}

export function writeDescriptorChannel(channel, descriptor, timeoutMs = 5000) {
  const payload = JSON.stringify(descriptor) + '\n';
  return new Promise((resolve, reject) => {
    let settled = false;
    const hasEvents = typeof channel.once === 'function';
    const cleanup = () => {
      clearTimeout(timer);
      channel.off?.('finish', onFinish);
      channel.off?.('close', onClose);
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const toError = (error) =>
      error instanceof Error ? error : new Error('shell channel write failed');
    // Keep an error listener attached until 'close' so a late emitErrorNT
    // after end(payload, cb) never crashes the process as unhandled.
    const onError = (error) => {
      if (!settled) finish(toError(error));
    };
    const onFinish = () => finish();
    const onClose = () => {
      channel.off?.('error', onError);
      if (channel.writableFinished) finish();
      else finish(new Error('shell channel closed before write completed'));
    };
    const timer = setTimeout(() => {
      finish(new Error('shell channel write timeout'));
    }, timeoutMs);
    if (hasEvents) {
      channel.on?.('error', onError);
      channel.once('finish', onFinish);
      channel.once('close', onClose);
    }
    try {
      channel.end(payload, (error) => {
        if (error) finish(toError(error));
        else finish();
      });
      if (!hasEvents) finish();
    } catch (error) {
      onError(error);
    }
  });
}
