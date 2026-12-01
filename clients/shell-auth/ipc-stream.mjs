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
