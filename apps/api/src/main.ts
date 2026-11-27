// The program's entry point: start the S1 API. Kept separate from server.ts so
// starting never depends on guessing how the file was launched (through a
// shortcut folder, a bundle, or directly).
import { buildServer } from './server.js';
import { config } from './config.js';

const app = await buildServer();
await app.listen({ port: config.PORT, host: '127.0.0.1' });
