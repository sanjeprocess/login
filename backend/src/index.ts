import { app } from './app.js';
import { config } from './config.js';
import type { Wf02ResultTracker } from './services/wf02Results.js';

const server = app.listen(config.PORT, () => {
  console.log(`Motor Insurance Gateway backend listening on port ${config.PORT}`);
  // Finish WF-02 sign-in cards left waiting before a restart: codes older than 5 minutes end as
  // Expired, known outcomes are retried, and the rest get their expiry timer back.
  void (app.locals.wf02Results as Wf02ResultTracker).sweep().catch((error: unknown) => {
    console.error('WF-02 sweep on start failed.', { error: error instanceof Error ? error.message : String(error) });
  });
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
