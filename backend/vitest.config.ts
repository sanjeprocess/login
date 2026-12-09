import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Tests never reach WorkHub24, even when backend/.env.local sets GATEWAY_MODE=wh24 for manual runs
    // (dotenv never overrides a variable that is already set).
    env: { GATEWAY_MODE: 'mock' }
  }
});
