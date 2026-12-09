import express, { type NextFunction, type Request, type Response } from 'express';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import helmet from 'helmet';
import { z } from 'zod';

import { config } from './config.js';
import { ApiError, errorResponse } from './errors.js';
import { createAuthRoutes } from './routes/auth.js';
import { createLoginRoutes } from './routes/login.js';
import { createRequestsRoutes } from './routes/requests.js';
import { createInsurerRoutes } from './routes/insurer.js';
import { createFinanceRoutes } from './routes/finance.js';
import mockInsurerRouter from './mockInsurer/router.js';
import { HttpWorkHub24Client } from './wh24/httpClient.js';
import { FakeWorkHub24Client } from './wh24/fakeClient.js';
import type { WorkHub24Client } from './wh24/client.js';
import { JsonOffersRepository, JsonOtpAttemptsRepository, type OffersRepository, type OtpAttemptsRepository } from './services/offersStore.js';
import { JsonWf02PendingStore, Wf02ResultTracker, type Wf02PendingStore } from './services/wf02Results.js';
import { InsurerRegistry } from './gateway/insurers/registry.js';
import { createGatewayRoutes } from './gateway/routes.js';
import { GatewayService } from './gateway/service.js';
import { MemoryGatewayStore, type GatewayStore } from './gateway/store.js';
import { loadGatewayWh24Config } from './gateway/wh24/gatewayConfig.js';
import { Wh24Rest } from './gateway/wh24/rest.js';
import { Wh24GatewayStore } from './gateway/wh24/wh24Store.js';
import multer from 'multer';

const defaultUploadDirectory = fileURLToPath(new URL('../data/uploads/', import.meta.url));
/** WF-02 sign-in cards still waiting for their result (backend/data/, gitignored). */
export const defaultWf02PendingFile = fileURLToPath(new URL('../data/wf02-pending.json', import.meta.url));
/** Gateway records in mock mode (backend/data/, gitignored). */
export const defaultGatewayMockFile = fileURLToPath(new URL('../data/gateway-mock.json', import.meta.url));

/** GATEWAY_MODE=wh24: WorkHub24 cards, datastores and views; otherwise the mock store. */
export function createGatewayStore(mockFile?: string): GatewayStore {
  if (config.GATEWAY_MODE !== 'wh24') return new MemoryGatewayStore(mockFile);
  const rest = new Wh24Rest({
    baseUrl: config.WH24_BASE_URL,
    tenant: config.WH24_TENANT_ID,
    clientId: config.WH24_CLIENT_ID,
    clientSecret: config.WH24_CLIENT_SECRET,
    grantType: config.WH24_GRANT_TYPE
  });
  // Full record JSON is kept in backend/data/wh24-json: WorkHub24 text fields are too short for it.
  return new Wh24GatewayStore(rest, loadGatewayWh24Config(), { sidecarDir: fileURLToPath(new URL('../data/wh24-json/', import.meta.url)) });
}

export function createApp({
  wh24Client,
  offersRepository,
  otpAttemptsRepository,
  uploadDirectory = defaultUploadDirectory,
  wf02PendingStore,
  wf02Results,
  gateway
}: {
  wh24Client?: WorkHub24Client;
  offersRepository?: OffersRepository;
  otpAttemptsRepository?: OtpAttemptsRepository;
  uploadDirectory?: string;
  /** Where waiting WF-02 cards are kept; in memory unless given (the server passes the JSON file). */
  wf02PendingStore?: Wf02PendingStore;
  wf02Results?: Wf02ResultTracker;
  /** Gateway v2 (quotes, requests, policies, pricing versions). Defaults to the store GATEWAY_MODE picks. */
  gateway?: GatewayService;
} = {}) {
  const app = express();
  const resolvedClient = wh24Client ?? (config.WH24_MODE === 'http' ? new HttpWorkHub24Client() : new FakeWorkHub24Client());
  const resolvedOffersRepository = offersRepository ?? new JsonOffersRepository();
  const resolvedOtpAttemptsRepository = otpAttemptsRepository ?? new JsonOtpAttemptsRepository();
  const resolvedWf02Results = wf02Results ?? new Wf02ResultTracker(resolvedClient, { store: wf02PendingStore });
  const resolvedGateway = gateway ?? new GatewayService(createGatewayStore(), new InsurerRegistry());

  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGIN.split(',').map((value) => value.trim()), credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use('/uploads', express.static(uploadDirectory));

  // Both sign-ins record each WF-02 card's outcome through one tracker (index.ts sweeps it on start).
  app.locals.wf02Results = resolvedWf02Results;
  app.use('/api/auth', createAuthRoutes(resolvedClient, resolvedWf02Results));
  // Front-door /login sign-in (User ID or mobile). Shares the session store with the email sign-in.
  app.use('/api/auth', createLoginRoutes(resolvedClient, resolvedWf02Results));
  // Gateway v2 (Partner, Insurer and ASIB workspaces).
  app.locals.gateway = resolvedGateway;
  // ASIB overview "Branches": distinct active partner branches in the finance users view.
  resolvedGateway.useFinanceUsers(async () => (await resolvedClient.queryDatastore('ds_finance_user', {})).map((row) => ({
    partnerCode: String(row.partnerCode ?? ''),
    branch: String(row.branch ?? ''),
    active: row.active === 'Yes'
  })));
  app.use('/api', createGatewayRoutes(resolvedGateway, uploadDirectory, config.BACKEND_PUBLIC_URL));
  // The earlier WF-01 webform screens (email links), kept under /api/legacy.
  app.use('/api/legacy', createRequestsRoutes(resolvedClient));
  app.use('/api/legacy', createInsurerRoutes(resolvedClient, resolvedOffersRepository, uploadDirectory));
  app.use('/api/legacy', createFinanceRoutes(resolvedClient, resolvedOffersRepository, resolvedOtpAttemptsRepository));
  app.use('/mock-insurer', mockInsurerRouter);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) {
      const fields: Record<string, string> = {};
      for (const issue of err.issues) {
        const key = issue.path.join('.') || 'body';
        fields[key] = issue.message;
      }
      return res.status(422).json({ error: { code: 'VALIDATION', message: 'Validation failed.', fields } });
    }

    if (err instanceof multer.MulterError) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? 'That file is too large.' : 'That upload could not be read.';
      return res.status(422).json({ error: { code: 'VALIDATION', message, fields: { [err.field ?? 'file']: message } } });
    }

    if (err instanceof ApiError) {
      const status = err.code === 'SESSION_EXPIRED' ? 401 : err.code === 'OTP_LOCKED' ? 429 : err.code === 'LINK_INVALID' ? 404 : err.code === 'NOT_AUTHORISED' ? 403 : err.code === 'REQUEST_CLOSED' ? 410 : err.code === 'DUPLICATE_CHASSIS' || err.code === 'ALREADY_SUBMITTED' || err.code === 'PENDING' || err.code === 'NOT_READY' ? 409 : err.code === 'OTP_INCORRECT' || err.code === 'OTP_EXPIRED' ? 400 : err.code === 'VALIDATION' ? 422 : 500;
      return res.status(status).json(errorResponse(err));
    }

    const message = err instanceof Error ? err.message : 'Unknown error';
    return res.status(500).json({ error: { code: 'UNKNOWN', message } });
  });

  return app;
}

export const app = createApp({
  wf02PendingStore: new JsonWf02PendingStore(defaultWf02PendingFile),
  gateway: new GatewayService(createGatewayStore(defaultGatewayMockFile), new InsurerRegistry())
});
