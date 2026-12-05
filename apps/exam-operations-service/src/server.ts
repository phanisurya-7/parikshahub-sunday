import { app } from './app';
import { env } from './config/env';

function startServer() {
  app.listen(env.port, () => {
    console.log(
      `[exam-operations-service] Listening internally on http://localhost:${env.port}`
    );
    console.log(
      `[exam-operations-service] Health endpoint: http://localhost:${env.port}/api/health`
    );
  });
}

startServer();
