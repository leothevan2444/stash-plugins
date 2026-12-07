// Observe the real local Stash subscription during isolated integration tests.
const socket = new WebSocket(process.argv[2], 'graphql-transport-ws');
const deadline = setTimeout(() => process.exit(1), 15000);
socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'connection_init' })));
socket.addEventListener('message', event => {
  const message = JSON.parse(event.data);
  if (message.type === 'connection_ack') {
    clearTimeout(deadline);
    socket.send(JSON.stringify({ id: 'native-progress', type: 'subscribe', payload: { query: 'subscription { jobsSubscribe { type job { id status description progress } } }' } }));
    process.stdout.write('ready\n');
  }
  const update = message.payload?.data?.jobsSubscribe;
  if (update?.job.description.includes('Metadata Translator ')) process.stdout.write(JSON.stringify({ type: update.type, status: update.job.status, progress: update.job.progress }) + '\n');
});
socket.addEventListener('error', () => process.exit(1));
process.on('SIGTERM', () => { socket.close(); setTimeout(() => process.exit(0), 50); });
