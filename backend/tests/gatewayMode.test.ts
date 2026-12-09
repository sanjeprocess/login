import { describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { createGatewayStore } from '../src/app.js';
import { MemoryGatewayStore } from '../src/gateway/store.js';

describe('gateway mode in tests', () => {
  it('stays mock even when .env.local sets GATEWAY_MODE=wh24 for manual runs', () => {
    expect(config.GATEWAY_MODE).toBe('mock');
    expect(createGatewayStore()).toBeInstanceOf(MemoryGatewayStore);
  });
});
