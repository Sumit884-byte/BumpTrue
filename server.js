import { createApp } from './server/app.js';

const port = Number(process.env.PORT || 3000);
const { server, mode } = createApp(process.env);
server.listen(port, () => {
  console.log(`BumpTrue running at http://localhost:${port}  (try-on mode: ${mode})`);
  if (mode === 'mock') console.log('No CLOTHSY_API_KEY set: try-ons return your own photo. Add a key to .env for live try-ons.');
});
