// Node's Windows kill() terminates directly. Deliver the signal to the pinned
// DSH CLI's own JS handler over its inherited private IPC channel instead.
if (process.channel) {
  const onMessage = (message) => {
    if (message?.aurigaDesktop !== 'stop') return;
    process.off('message', onMessage);
    const shutdown = () => {
      if (!process.listenerCount('SIGTERM')) return false;
      process.emit('SIGTERM');
      // Let the CLI acknowledge the signal before closing the private channel.
      // The owner no longer answers requests. Wake pending control callers
      // during disposal and prevent new requests from waiting for a reply.
      if (process.connected) process.disconnect();
      return true;
    };
    if (shutdown()) return;
    const timer = setInterval(() => {
      if (shutdown()) clearInterval(timer);
    }, 50);
    timer.unref();
  };
  process.on('message', onMessage);
  process.channel.unref();
}
