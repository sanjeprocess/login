/**
 * Demo backend (mock mode only): the real Express app and GatewayService with the fake user directory
 * and an in-memory store, seeded through the round 2 flow so every screen has data:
 *   price -> submit -> consent -> binding (cover note) -> ASIB documents -> policy upload,
 * stopping some requests along the way (Awaiting consent, Referred, Binding, Documents pending with one
 * or two documents received, Awaiting policy). Issued policies are spread over the last months so the
 * management dashboard charts, branch and insurer tables, collection and renewals all show something.
 *
 *   npm run demo                 listens on PORT (4000); frontend: VITE_USE_MOCK_API=false npm run dev
 *
 * Writes backend/data/demo-sessions.json (gitignored) with a 30-minute session for a branch user (FU-01),
 * the Bank of Ceylon manager (FU-03, All branches), an insurer (IU-01) and ASIB (AU-01), and prints how
 * to open each. Never prints sign-in or consent codes, or full mobile numbers.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { config } from '../src/config.js';

if (config.GATEWAY_MODE === 'wh24') {
  console.error('The demo server runs in mock mode only (GATEWAY_MODE is wh24). Nothing was started.');
  process.exit(2);
}

const { createApp } = await import('../src/app.js');
const { issueSession } = await import('../src/auth/sessionService.js');
const { CoverNoteStore } = await import('../src/gateway/coverNote.js');
const { InsurerRegistry } = await import('../src/gateway/insurers/registry.js');
const { GatewayService } = await import('../src/gateway/service.js');
const { MemoryGatewayStore } = await import('../src/gateway/store.js');
const { MemoryOffersRepository, MemoryOtpAttemptsRepository } = await import('../src/services/offersStore.js');
const { findActiveUserRow, sessionUserOf, toDirectoryUser } = await import('../src/services/users.js');
const { FakeWorkHub24Client } = await import('../src/wh24/fakeClient.js');

type Actor = { userCode: string; name: string; role: 'finance' | 'insurer' | 'asib'; epfNo?: string };
type Scope = Parameters<InstanceType<typeof GatewayService>['getRequest']>[0];

const DATA = fileURLToPath(new URL('../data/', import.meta.url));
const uploadDirectory = mkdtempSync(path.join(tmpdir(), 'ibg-demo-uploads-'));
mkdirSync(path.join(uploadDirectory, 'gateway'), { recursive: true });

// A clock the seed moves back in time; afterwards it is the real time.
let clock: Date | null = null;
const now = () => clock ?? new Date();
let lastCode = '';

const directory = new FakeWorkHub24Client();
const store = new MemoryGatewayStore();
const gateway = new GatewayService(store, new InsurerRegistry(), {
  now,
  codeGenerator: () => (lastCode = String(100000 + Math.floor(Math.random() * 900000))),
  coverNotes: new CoverNoteStore(path.join(DATA, 'demo-cover-notes'), config.BACKEND_PUBLIC_URL)
});
const app = createApp({ wh24Client: directory, offersRepository: new MemoryOffersRepository(), otpAttemptsRepository: new MemoryOtpAttemptsRepository(), uploadDirectory, gateway });

async function user(view: 'ds_finance_user' | 'ds_insurer_user' | 'ds_asib_user', userCode: string) {
  const row = await findActiveUserRow(directory, view, (r) => r.userCode === userCode, 'user code');
  if (!row) throw new Error(`${userCode} is not in the fake directory.`);
  return toDirectoryUser(directory, view, row);
}

const actorOf = (u: Awaited<ReturnType<typeof user>>): Actor => ({ userCode: u.userCode, name: u.name, role: u.role, ...(u.epfNo ? { epfNo: u.epfNo } : {}) });
const partnerScope = (u: Awaited<ReturnType<typeof user>>): Scope => ({ kind: 'partner', partnerCode: u.partnerCode ?? '', branch: u.branch ?? '' });
const ASIB: Scope = { kind: 'asib' };

type Stop = 'Awaiting consent' | 'Referred' | 'Binding' | 'Documents pending' | 'Awaiting policy' | 'Policy issued';
interface Seed {
  by: 'FU-01' | 'FU-02';
  daysAgo: number;
  insurer: 'INS-A' | 'INS-B' | 'INS-C';
  plan?: 'COMP' | 'TPFT' | 'TP';
  customer: string;
  nic: string;
  vehicle: [make: string, model: string, year: number, value: number];
  usage?: 'Private' | 'Hiring' | 'Rent';
  addOns?: ('SRCC' | 'TERR' | 'FLOOD' | 'PA' | 'TOW')[];
  driverAge?: number;
  stop: Stop;
  docs?: ('photos' | 'valuation' | 'proposal')[];
  paid?: boolean;
  /** Minutes from request to cover note (turnaround). */
  minutes?: number;
}

const SEEDS: Seed[] = [
  // Issued over the year: dashboard months, branches and insurers.
  { by: 'FU-02', daysAgo: 340, insurer: 'INS-B', customer: 'Ruwan Senanayake', nic: '198845612309', vehicle: ['Honda', 'Vezel', 2018, 7_400_000], usage: 'Hiring', stop: 'Policy issued', paid: true, minutes: 9 },
  { by: 'FU-01', daysAgo: 320, insurer: 'INS-A', customer: 'Anushka Dias', nic: '199145600231', vehicle: ['Toyota', 'Axio', 2017, 5_600_000], stop: 'Policy issued', paid: true, minutes: 6 },
  { by: 'FU-01', daysAgo: 210, insurer: 'INS-C', customer: 'Chathura Wijesinghe', nic: '198734521876', vehicle: ['Suzuki', 'Swift', 2020, 6_100_000], addOns: ['SRCC'], stop: 'Policy issued', paid: true, minutes: 14 },
  { by: 'FU-02', daysAgo: 150, insurer: 'INS-A', customer: 'Harsha Gamage', nic: '199512309845', vehicle: ['Nissan', 'X-Trail', 2019, 11_200_000], addOns: ['SRCC', 'FLOOD'], stop: 'Policy issued', paid: true, minutes: 5 },
  { by: 'FU-01', daysAgo: 95, insurer: 'INS-B', customer: 'Dilrukshi Perera', nic: '199367801245', vehicle: ['Toyota', 'Vitz', 2018, 4_900_000], addOns: ['TOW'], stop: 'Policy issued', paid: true, minutes: 7 },
  { by: 'FU-01', daysAgo: 40, insurer: 'INS-A', customer: 'Fathima Rizwan', nic: '199578001234', vehicle: ['Toyota', 'Premio', 2020, 9_200_000], addOns: ['SRCC', 'TERR'], stop: 'Policy issued', minutes: 4 },
  { by: 'FU-02', daysAgo: 12, insurer: 'INS-C', plan: 'TPFT', customer: 'Kamani Ratnayake', nic: '198956734120', vehicle: ['Honda', 'Fit', 2016, 3_800_000], usage: 'Rent', stop: 'Policy issued', minutes: 11 },
  { by: 'FU-01', daysAgo: 3, insurer: 'INS-B', customer: 'Sahan Abeywickrama', nic: '199823410987', vehicle: ['Mazda', 'Axela', 2019, 8_700_000], addOns: ['PA'], stop: 'Policy issued', minutes: 5 },
  // Waiting on the insurer to issue.
  { by: 'FU-01', daysAgo: 2, insurer: 'INS-A', customer: 'Dinesh Kumara', nic: '198512304567', vehicle: ['Mitsubishi', 'Montero', 2021, 21_500_000], addOns: ['SRCC', 'TERR', 'FLOOD'], stop: 'Awaiting policy', minutes: 8 },
  // ASIB collecting documents: one or two received.
  { by: 'FU-01', daysAgo: 1, insurer: 'INS-A', customer: 'Ishara Gunawardena', nic: '887654321V', vehicle: ['Nissan', 'Leaf', 2017, 4_800_000], stop: 'Documents pending', docs: ['photos'], minutes: 6 },
  { by: 'FU-02', daysAgo: 0.5, insurer: 'INS-C', plan: 'TPFT', customer: 'Tharindu Bandara', nic: '199733400871', vehicle: ['Suzuki', 'Alto', 2019, 3_100_000], usage: 'Rent', stop: 'Documents pending', docs: ['photos', 'valuation'], minutes: 10 },
  // Earlier in the flow.
  { by: 'FU-01', daysAgo: 0.3, insurer: 'INS-A', customer: 'Nuwan Jayawardena', nic: '199034500987', vehicle: ['Honda', 'Grace', 2019, 6_200_000], usage: 'Hiring', addOns: ['SRCC', 'FLOOD', 'TOW'], stop: 'Binding' },
  { by: 'FU-01', daysAgo: 0.1, insurer: 'INS-A', customer: 'Malini Rajapaksa', nic: '200354812690', vehicle: ['Suzuki', 'Wagon R', 2018, 4_200_000], driverAge: 23, stop: 'Referred' },
  { by: 'FU-01', daysAgo: 0.05, insurer: 'INS-B', customer: 'Kasun Perera', nic: '199012345678', vehicle: ['Toyota', 'Aqua', 2019, 8_500_000], addOns: ['SRCC', 'TERR'], stop: 'Awaiting consent' },
  { by: 'FU-02', daysAgo: 0.02, insurer: 'INS-C', plan: 'TPFT', customer: 'Sanduni Peiris', nic: '199265401234', vehicle: ['Toyota', 'Axio', 2016, 5_100_000], stop: 'Awaiting consent' }
];

const INSURER_USERS: Record<string, string> = { 'INS-A': 'IU-01', 'INS-B': 'IU-02' };
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function seed() {
  const asib = actorOf(await user('ds_asib_user', 'AU-01'));
  let mobile = 0;
  for (const s of SEEDS) {
    clock = new Date(Date.now() - s.daysAgo * 86_400_000);
    const advance = (minutes: number) => { clock = new Date(clock!.getTime() + minutes * 60_000); };
    const finance = await user('ds_finance_user', s.by);
    const partner = actorOf(finance);
    const scope = partnerScope(finance);
    const quote = {
      policyType: 'Individual' as const, category: 'Motor car', make: s.vehicle[0], model: s.vehicle[1], year: s.vehicle[2], value: s.vehicle[3],
      driverAge: s.driverAge ?? 38, usage: s.usage ?? 'Private', claimsLast3Years: 0, addOns: s.addOns ?? [], prequal: [true, true, true, true, true]
    };
    const plan = s.plan ?? 'COMP';
    const { requestNo } = await gateway.submit(partner, { partnerCode: finance.partnerCode ?? '', partnerName: finance.partner ?? '', branch: finance.branch ?? '', email: finance.email, mobile: finance.mobile }, {
      quote: { ...quote, addOns: plan === 'COMP' ? quote.addOns : [] },
      choice: { insurerCode: s.insurer, plan },
      customer: { name: s.customer, nic: s.nic, mobile: `07700${String(100 + mobile++).padStart(5, '0')}`, address: 'Colombo' },
      vehicle: { registrationNo: `CA${String(4000 + mobile)}`, chassisNo: `DEMO-${requestSuffix(mobile)}`, engineNo: `ENG-${requestSuffix(mobile)}` },
      finance: { reference: `LF/${finance.branch === 'Kandy City' ? 'KDY' : 'C02'}/2026/${String(400 + mobile).padStart(5, '0')}` },
      agreement: 'Yes'
    });
    if (s.stop === 'Awaiting consent') continue;
    const total = s.minutes ?? 6;
    advance(Math.max(1, Math.floor(total / 3)));
    await gateway.sendConsent(partner, scope, requestNo);
    const verified = await gateway.verifyConsent(partner, scope, requestNo, lastCode);
    if (s.stop === 'Referred' || verified.status === 'Referred') continue;
    if (s.stop === 'Binding') continue;
    advance(total - Math.max(1, Math.floor(total / 3)));
    const insurerUser = INSURER_USERS[s.insurer];
    const insurerActor: Actor = insurerUser ? actorOf(await user('ds_insurer_user', insurerUser)) : { userCode: `${s.insurer}-UW`, name: 'HNB General underwriter', role: 'insurer' };
    const insurerScope: Scope = { kind: 'insurer', insurerCode: s.insurer };
    await gateway.binding(insurerActor, insurerScope, requestNo, { decision: 'approve', coverStart: iso(clock!), note: 'Demo' });
    advance(60);
    const docs = s.stop === 'Documents pending' ? s.docs ?? ['photos'] : ['photos', 'valuation', 'proposal'] as const;
    for (const key of docs) {
      advance(20);
      await gateway.updateDocuments(asib, requestNo, { [key]: true });
    }
    if (s.stop !== 'Policy issued') continue;
    advance(120);
    const start = (await gateway.getRequest(ASIB, requestNo)).binding!.coverStart;
    const end = new Date(`${start}T00:00:00Z`);
    end.setUTCFullYear(end.getUTCFullYear() + 1);
    end.setUTCDate(end.getUTCDate() - 1);
    const fileName = `demo-policy-${requestNo}.pdf`;
    writeFileSync(path.join(uploadDirectory, 'gateway', fileName), '%PDF-1.4\n% demo policy\n');
    const policyNo = `${s.insurer.slice(-1)}/MV/26/${requestNo.slice(-5)}`;
    await gateway.uploadPolicy(insurerActor, insurerScope, requestNo, { policyNo, startDate: start, endDate: iso(end) }, {
      policyPdf: { originalName: `Policy_schedule_${policyNo.replace(/\//g, '-')}.pdf`, size: 24, url: `${config.BACKEND_PUBLIC_URL.replace(/\/+$/, '')}/uploads/gateway/${fileName}` }
    });
    // The gateway has no payment screen yet: mark older demo policies Paid directly in the memory store.
    if (s.paid) {
      const state = (store as unknown as { state: { policies: { policyNo: string; paymentStatus: string }[] } }).state;
      for (const p of state.policies) if (p.policyNo === policyNo) p.paymentStatus = 'Paid';
    }
  }
  clock = null;
}

function requestSuffix(n: number) {
  return String(6_789_000 + n);
}

async function writeSessions() {
  const who: [string, 'ds_finance_user' | 'ds_insurer_user' | 'ds_asib_user', string, string][] = [
    ['finance', 'ds_finance_user', 'FU-01', '/p/home'],
    ['manager', 'ds_finance_user', 'FU-03', '/p/dashboard'],
    ['insurer', 'ds_insurer_user', 'IU-01', '/i/home'],
    ['asib', 'ds_asib_user', 'AU-01', '/a/overview']
  ];
  const out: Record<string, unknown> = {};
  console.log('\nSessions (30 minutes). In the browser console of the frontend, paste one line, then open the path:');
  for (const [label, view, code, home] of who) {
    const u = await user(view, code);
    const sessionUser = sessionUserOf(u);
    const s = issueSession({ user: sessionUser, purpose: label === 'insurer' ? 'insurer_signin' : label === 'asib' ? 'asib_signin' : 'finance_signin' });
    const browserUser = { ...sessionUser, ...(u.role === 'asib' ? { team: u.team } : {}) };
    out[label] = { userCode: code, name: u.name, home, token: s.token, expiresAt: s.expiresAt, user: browserUser };
    const snippet = `sessionStorage.setItem('mig.session', ${JSON.stringify(JSON.stringify({ token: s.token, expiresAt: s.expiresAt, user: browserUser }))})`;
    console.log(`  ${label.padEnd(8)} ${code} ${u.name.padEnd(24)} ${home}\n           ${snippet}`);
  }
  mkdirSync(DATA, { recursive: true });
  writeFileSync(path.join(DATA, 'demo-sessions.json'), JSON.stringify(out, null, 2));
  console.log(`\nWritten to ${path.join(DATA, 'demo-sessions.json')}. Or sign in at /login with a User ID (the fake directory shows codes in the server log).`);
}

await seed();
const requests = await gateway.listRequests(ASIB);
const counts = requests.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});
console.log(`Seeded ${requests.length} requests: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}`);

const server = app.listen(config.PORT, async () => {
  console.log(`Demo backend (mock mode) on ${config.BACKEND_PUBLIC_URL} (port ${config.PORT})`);
  await writeSessions();
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
