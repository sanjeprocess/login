import { mkdirSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';

import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';

import { requireRole, sessionUser } from '../auth/middleware.js';
import { ApiError } from '../errors.js';
import type { SessionUser } from '../types.js';
import { ADD_ON_CODES, ADD_ON_NAMES, DESIGN_CATEGORIES, OFFERED_ADD_ONS, USAGES, type Usage } from './pricing/motorRating.js';
import { partnerDashboard, PERIODS } from './partnerDashboard.js';
import { PREQUAL_QUESTIONS, type GatewayService, type UploadedFile } from './service.js';
import { REQUEST_STATUSES, type Actor, type RequestStatus, type Scope } from './types.js';

const quoteSchema = z.object({
  policyType: z.enum(['Individual', 'Corporate']),
  category: z.string().refine((c) => c in DESIGN_CATEGORIES, 'Choose a vehicle category.'),
  make: z.string().trim().min(1, 'Enter the make.').max(60),
  model: z.string().trim().min(1, 'Enter the model.').max(60),
  year: z.coerce.number().int().min(1950, 'Enter the year of manufacture.').max(2100),
  value: z.coerce.number().positive('Enter the vehicle value.').max(1_000_000_000),
  driverAge: z.coerce.number().int().min(17, 'Driver must be 17 or older.').max(100),
  usage: z.enum(USAGES as [Usage, ...Usage[]], { message: 'Choose Private, Hiring or Rent.' }),
  claimsLast3Years: z.coerce.number().int().min(0).max(20),
  addOns: z.array(z.enum(ADD_ON_CODES as [string, ...string[]])).default([]),
  prequal: z.array(z.boolean()).length(5)
});

const submitSchema = z.object({
  quote: quoteSchema,
  choice: z.object({ insurerCode: z.string().min(1), plan: z.enum(['COMP', 'TPFT', 'TP']) }),
  customer: z.object({
    name: z.string().trim().min(2, 'Enter the full name.').max(120),
    nic: z.string().trim().min(5, 'Enter the NIC or business registration number.').max(20),
    mobile: z.string().trim().min(9, 'Enter the mobile number.').max(20),
    email: z.string().trim().email('Enter a valid email.').optional().or(z.literal('')),
    address: z.string().trim().min(5, 'Enter the address.').max(200)
  }),
  vehicle: z.object({
    registrationNo: z.string().trim().max(20).default(''),
    chassisNo: z.string().trim().min(3, 'Enter the chassis number.').max(40),
    engineNo: z.string().trim().min(3, 'Enter the engine number.').max(40)
  }),
  finance: z.object({ reference: z.string().trim().max(40).default(''), facilityAmount: z.coerce.number().nonnegative().optional() }),
  agreement: z.enum(['Yes', 'No']),
  disagreement: z.string().trim().max(1000).optional()
}).superRefine((v, ctx) => {
  if (v.agreement === 'No' && !v.disagreement) ctx.addIssue({ code: 'custom', path: ['disagreement'], message: 'Say what the customer disagrees with.' });
  if (v.quote.policyType === 'Individual' && !/^(\d{9}[VvXx]|\d{12})$/.test(v.customer.nic)) {
    ctx.addIssue({ code: 'custom', path: ['customer', 'nic'], message: '9 digits + V or X, or 12 digits' });
  }
});

const referralSchema = z.object({
  decision: z.enum(['Approved', 'Approved with loading', 'Declined']),
  loadingPct: z.coerce.number().optional(),
  reason: z.string().trim().min(3, 'Give a reason the partner can read.').max(1000)
});

const bindingSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  coverStart: z.string().default(''),
  note: z.string().trim().max(500).optional()
});

const policySchema = z.object({
  policyNo: z.string().trim().max(40).default(''),
  startDate: z.string().default(''),
  endDate: z.string().default('')
});

const insurerPatchSchema = z.object({
  pricingMethod: z.enum(['API', 'Macro']).optional(),
  bindingMethod: z.enum(['API', 'Portal']).optional(),
  contactEmail: z.string().email().optional(),
  quoteApiUrl: z.string().trim().max(300).optional(),
  acceptReferrals: z.boolean().optional(),
  referralHours: z.coerce.number().int().min(1).max(72).optional(),
  active: z.boolean().optional()
});

const versionSchema = z.object({
  insurerCode: z.string().min(1, 'Choose an insurer.'),
  version: z.string().trim().min(1, 'Enter a version name.').max(40)
});

/** Optional list filters: ?status=Binding&from=2026-12-01&to=2026-12-31&requestNo=IBG-... */
const filterSchema = z.object({
  status: z.enum(REQUEST_STATUSES as [RequestStatus, ...RequestStatus[]]).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  requestNo: z.string().max(40).optional()
});

/** Multipart text fields: an empty string means "not given". */
const blank = (v: unknown) => (v === '' || v === undefined || v === null ? undefined : v);
const policyUpdateSchema = z.object({
  change: z.enum(['Renewal', 'Endorsement', 'Cancellation']),
  startDate: z.preprocess(blank, z.string().trim().max(10).optional()),
  endDate: z.preprocess(blank, z.string().trim().max(10).optional()),
  premium: z.preprocess(blank, z.coerce.number().optional()),
  note: z.string().trim().max(1000).default('')
});

const documentsSchema = z.object({ photos: z.boolean().optional(), valuation: z.boolean().optional(), proposal: z.boolean().optional() }).strict();

const approveSchema = z.object({ decision: z.enum(['approve', 'reject']), comment: z.string().trim().max(500).optional() });

export function actorOf(user: SessionUser): Actor {
  return { userCode: user.userCode || user.email, name: user.name, role: user.role, ...(user.epfNo ? { epfNo: user.epfNo } : {}) };
}

export const isManagement = (user: SessionUser) => user.role === 'finance' && user.access === 'All branches';

export function scopeOf(user: SessionUser): Scope {
  if (user.role === 'asib') return { kind: 'asib' };
  if (user.role === 'insurer') return { kind: 'insurer', insurerCode: user.insurerCode ?? '' };
  return { kind: 'partner', partnerCode: user.partnerCode ?? '', branch: user.branch ?? '', ...(isManagement(user) ? { allBranches: true } : {}) };
}

/** Partner management users ("All branches") see the dashboard and policies; they cannot quote. */
function refuseManagement(req: Request) {
  if (isManagement(sessionUser(req))) throw new ApiError('NOT_AUTHORISED', 'Management users cannot create quotes. Ask a branch user to quote.');
}

type Handler = (req: Request, res: Response) => Promise<unknown>;
const route = (fn: Handler): RequestHandler => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).then((body) => {
    if (!res.headersSent) res.status(200).set('cache-control', 'no-store').json(body ?? { ok: true });
  }, next);
};

/** A route parameter as one string (Express types allow arrays). */
const param = (req: Request, name: string) => String(req.params[name] ?? '');

const ctx = (req: Request) => {
  const user = sessionUser(req);
  return { user, actor: actorOf(user), scope: scopeOf(user) };
};

export function createGatewayRoutes(service: GatewayService, uploadDirectory: string, publicUrl: string) {
  const router = express.Router();
  const gatewayDir = path.join(uploadDirectory, 'gateway');
  mkdirSync(gatewayDir, { recursive: true });

  const docTypes = /^(application\/pdf|image\/(png|jpeg|svg\+xml))$/;
  const policyUpload = multer({
    dest: gatewayDir,
    limits: { fileSize: 10 * 1024 * 1024, files: 3 },
    fileFilter: (_req, file, cb) => (docTypes.test(file.mimetype) ? cb(null, true) : cb(new ApiError('VALIDATION', 'Attach a PDF, JPG, PNG or SVG file.', { fields: { [file.fieldname]: 'PDF, JPG, PNG or SVG only.' } })))
  });
  const policyUpdateUpload = multer({
    dest: gatewayDir,
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => (file.mimetype === 'application/pdf' ? cb(null, true) : cb(new ApiError('VALIDATION', 'Attach the document as a PDF.', { fields: { document: 'PDF only.' } })))
  });
  const macroUpload = multer({
    dest: gatewayDir,
    limits: { fileSize: 20 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => (/\.(xlsx|xlsm)$/i.test(file.originalname) ? cb(null, true) : cb(new ApiError('VALIDATION', 'Upload the rating workbook (.xlsx or .xlsm).', { fields: { file: '.xlsx or .xlsm only.' } })))
  });
  const fileOf = (f?: Express.Multer.File): UploadedFile | undefined =>
    f ? { originalName: f.originalname, size: f.size, url: `${publicUrl.replace(/\/+$/, '')}/uploads/gateway/${f.filename}` } : undefined;

  /** What the quote wizard needs to draw its choices. */
  router.get('/gateway/meta', requireRole('finance', 'insurer', 'asib'), route(async () => ({
    categories: Object.keys(DESIGN_CATEGORIES),
    prequalQuestions: PREQUAL_QUESTIONS,
    addOns: OFFERED_ADD_ONS.map((code) => ({ code, name: ADD_ON_NAMES[code] })),
    insurers: (await service.listInsurers()).filter((i) => i.active).map((i) => ({ code: i.code, name: i.name }))
  })));

  // ---------- Partner ----------
  router.post('/quotes/price', requireRole('finance', 'asib'), route(async (req) => {
    refuseManagement(req);
    return service.price(quoteSchema.parse(req.body) as never);
  }));

  router.post('/requests', requireRole('finance'), route(async (req) => {
    refuseManagement(req);
    const { user, actor } = ctx(req);
    const body = submitSchema.parse(req.body);
    return service.submit(actor, {
      partnerCode: user.partnerCode ?? '',
      partnerName: user.partner ?? '',
      branch: user.branch ?? '',
      email: user.email,
      mobile: user.mobile ?? ''
    }, {
      ...body,
      customer: { ...body.customer, email: body.customer.email || undefined }
    } as never);
  }));

  router.get('/requests', requireRole('finance', 'insurer', 'asib'), route(async (req) => service.listRequests(ctx(req).scope, filterSchema.parse(req.query))));
  router.get('/requests/:no', requireRole('finance', 'insurer', 'asib'), route(async (req) => service.getRequest(ctx(req).scope, param(req, 'no'))));

  router.post('/requests/:no/consent/send', requireRole('finance'), route(async (req) => {
    const { actor, scope } = ctx(req);
    return service.sendConsent(actor, scope, param(req, 'no'));
  }));
  router.post('/requests/:no/consent/verify', requireRole('finance'), route(async (req) => {
    const { actor, scope } = ctx(req);
    const { code } = z.object({ code: z.string().trim().max(10) }).parse(req.body);
    return service.verifyConsent(actor, scope, param(req, 'no'), code);
  }));

  // ---------- Insurer (own insurer_code only) ----------
  router.get('/insurer/queue', requireRole('insurer'), route(async (req) => {
    const type = z.enum(['referrals', 'bindings', 'uploads', 'all']).catch('all').parse(req.query.type);
    return service.insurerQueue(ctx(req).scope, type);
  }));
  router.post('/insurer/requests/:no/referral-decision', requireRole('insurer'), route(async (req) => {
    const { actor, scope } = ctx(req);
    return service.referralDecision(actor, scope, param(req, 'no'), referralSchema.parse(req.body));
  }));
  router.post('/insurer/requests/:no/binding', requireRole('insurer'), route(async (req) => {
    const { actor, scope } = ctx(req);
    return service.binding(actor, scope, param(req, 'no'), bindingSchema.parse(req.body));
  }));
  router.post(
    '/insurer/requests/:no/policy',
    requireRole('insurer'),
    policyUpload.fields([{ name: 'policyPdf', maxCount: 1 }, { name: 'card', maxCount: 1 }, { name: 'qr', maxCount: 1 }]),
    route(async (req) => {
      const { actor, scope } = ctx(req);
      const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
      return service.uploadPolicy(actor, scope, param(req, 'no'), policySchema.parse(req.body), {
        policyPdf: fileOf(files.policyPdf?.[0]),
        card: fileOf(files.card?.[0]),
        qr: fileOf(files.qr?.[0])
      });
    })
  );

  /** Portal policy update (renewal, endorsement, cancellation) by the policy's own insurer. */
  router.post(
    '/insurer/policies/:policyNo/update',
    requireRole('insurer'),
    policyUpdateUpload.single('document'),
    route(async (req) => {
      const { actor, scope } = ctx(req);
      return service.updatePolicy(actor, scope, param(req, 'policyNo'), policyUpdateSchema.parse(req.body), fileOf(req.file));
    })
  );

  // ---------- Policies (scoped) ----------
  router.get('/policies', requireRole('finance', 'insurer', 'asib'), route(async (req) => service.listPolicies(ctx(req).scope, filterSchema.parse(req.query))));
  router.get('/policies/:no', requireRole('finance', 'insurer', 'asib'), route(async (req) => service.getPolicy(ctx(req).scope, param(req, 'no'))));

  /** Partner management dashboard (a branch user sees their branch; "All branches" sees the partner). */
  router.get('/partner/dashboard', requireRole('finance'), route(async (req) => {
    const period = z.enum(PERIODS).catch('year').parse(req.query.period);
    return partnerDashboard(service, ctx(req).scope, period);
  }));

  /** Cover note PDF: a signed link (written to the WF-01 card), so it opens without a session. */
  router.get('/cover-notes/:file', async (req, res, next) => {
    try {
      const file = param(req, 'file');
      if (!service.coverNotes.verify(file, String(req.query.sig ?? ''))) throw new ApiError('LINK_INVALID', 'This cover note link is not valid.');
      const pdf = await service.coverNotes.read(file);
      if (!pdf) throw new ApiError('LINK_INVALID', 'Cover note not found.');
      res.status(200).set({ 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${file}"`, 'cache-control': 'private, no-store' }).send(pdf);
    } catch (error) {
      next(error);
    }
  });

  // ---------- ASIB ----------
  router.post('/asib/requests/:no/documents', requireRole('asib'), route(async (req) => service.updateDocuments(ctx(req).actor, param(req, 'no'), documentsSchema.parse(req.body))));
  router.get('/asib/overview', requireRole('asib'), route(async () => service.asibOverview()));
  router.get('/asib/queue', requireRole('asib'), route(async () => service.asibQueue()));
  router.get('/asib/insurers', requireRole('asib'), route(async () => service.listInsurers()));
  router.put('/asib/insurers/:code', requireRole('asib'), route(async (req) => service.updateInsurer(ctx(req).actor, param(req, 'code'), insurerPatchSchema.parse(req.body))));
  router.get('/asib/audit', requireRole('asib'), route(async (req) => service.listAudit(filterSchema.parse(req.query))));

  router.get('/pricing-versions', requireRole('asib'), route(async () => service.listPricingVersions()));
  router.get('/pricing-exceptions', requireRole('asib'), route(async () => service.listPricingExceptions()));
  router.post('/pricing-versions', requireRole('asib'), macroUpload.single('file'), route(async (req) => {
    const body = versionSchema.parse(req.body);
    if (!req.file) throw new ApiError('VALIDATION', 'Attach the rating workbook.', { fields: { file: 'Attach the rating workbook.' } });
    const file = req.file;
    try {
      return await service.uploadPricingVersion(ctx(req).actor, { ...body, fileName: file.originalname, fileBuffer: await readFile(file.path) });
    } finally {
      await unlink(file.path);
    }
  }));
  router.post('/pricing-versions/:id/approve', requireRole('asib'), route(async (req) => service.approvePricingVersion(ctx(req).actor, param(req, 'id'), approveSchema.parse(req.body))));

  return router;
}
