// Node's Windows kill() terminates directly. Deliver the signal to the pinned
// DSH CLI's own JS handler over its inherited private IPC channel instead.
if (process.channel) {
  const onMessage = (message) => {
    if (message?.aurigaDesktop !== 'stop') return;
    process.off('message', onMessage);
    // The launcher no longer answers control requests once it requests a stop.
    // Wake pending callers and prevent new ones from waiting through disposal.
    if (process.connected) process.disconnect();
    const shutdown = () => {
      if (!process.listenerCount('SIGTERM')) return false;
      process.emit('SIGTERM');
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
