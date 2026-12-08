import { B, ban, Blocks, btns, Cc, chart, chk, form, kpi, kv, lst, MONTHS, R, S, tbl, tl, bar, type Block, type ListItem } from '../blocks';
import { I } from '../theme';
import { Workspace, type Heading, type Role } from '../Workspace';

/*
 * Tier 3: designed screens with the design's sample data (static), ported from SC['<id>'] in
 * docs/design/Insurance-Brokers-Gateway.html. They become live as their APIs are built.
 */

/** Design list rows: [av, title, sub, value, chip, to, valueSub, bar]. */
const L = (r: (string | null | undefined)[]): ListItem => ({ av: r[0] ?? '', t: r[1] ?? '', s: r[2] ?? '', v: r[3] ?? undefined, chip: r[4] ?? undefined, to: r[5] ?? undefined, vs: r[6] ?? undefined, bar: r[7] ?? undefined });

interface StaticDef { role: Role; active: string; h: Heading; blocks: Block[] }

const SC: Record<string, StaticDef> = {
  'p-dashboard': {
    role: 'finance', active: 'dash',
    h: { pre: 'Branch dashboard', sub: 'BOC Leasing · Colombo 02 · January to December 2026' },
    blocks: [
      kpi('Requests', '1,853', '+12% on 2025', I.file, 'blue'), kpi('Conversion', '62%', 'Requests that became policies', I.check, 'green'), kpi('Renewals retained', '81%', '+4 points on 2025', I.renew, 'teal'), kpi('Average turnaround', '1.4 days', 'Request to policy issued', I.clock, 'amber'),
      chart('Requests and policies issued', 'Colombo 02 branch, 2026', { seg: ['3M', '6M', '1Y'], segOn: 2, series: [[120, 132, 128, 141, 150, 146, 158, 171, 165, 180, 176, 186], [70, 78, 75, 84, 90, 88, 97, 104, 99, 111, 108, 116]], names: ['Requests', 'Policies issued'], max: 200, yl: ['200', '150', '100', '50', '0'], xl: MONTHS, tip: 9, tipLabel: 'October 2026', tipValue: '180 requests · 111 issued' }),
      lst('Policies by insurer', 'Share of policies issued this year', [['A', 'Fairfirst Insurance', '42% of policies', '481', null, null, null, '42%'], ['B', 'Orient Insurance', '35% of policies', '401', null, null, null, '35%'], ['C', 'HNB General Insurance', '23% of policies', '264', null, null, null, '23%']].map(L), { span: 6 }),
      lst('Renewals pipeline', 'Policies coming up for renewal', [['7', 'Due in 7 days', '2 quoted, 4 not started', '6', null, null, null, '18%'], ['30', 'Due in 30 days', '9 quoted, 10 not started', '19', null, null, null, '56%'], ['60', 'Due in 60 days', 'None quoted yet', '34', null, null, null, '100%']].map(L), { span: 6 }),
    ],
  },

  'a-exceptions': {
    role: 'asib', active: 'exc',
    h: { pre: 'Exception queue', sub: 'Requests that could not move on by themselves' },
    blocks: [
      kpi('Pricing failures', '4', 'Macro or rate table gaps', I.layers, 'red'), kpi('Insurer API errors', '3', 'Fairfirst Insurance timeouts since 09:10', I.alert, 'amber'), kpi('Possible duplicates', '5', 'Same NIC or chassis', I.users, 'blue'), kpi('Incomplete data', '7', 'Missing fields after binding', I.file, 'teal'),
      tbl('Exceptions', 'Assign one to yourself, then resolve it', ['Exception', 'Request', 'Detail', 'Raised', 'Assigned to', 'Status', ''], [
        [S('Pricing failure', '', true), R('IBG-2026-01480', 'a-queue'), 'HNB General Insurance macro v4.2 returned no rate for Hybrid category', 'Today, 09:52', 'Shehani W.', Cc('Assigned'), B('Resolve')],
        [S('Insurer API error', '', true), R('IBG-2026-01478', 'a-queue'), 'Fairfirst Insurance quote API timed out 3 times (504)', 'Today, 09:14', 'Unassigned', Cc('Open'), B('Assign to me')],
        [S('Possible duplicate', '', true), R('IBG-2026-01482', 'a-queue'), 'NIC 199012345678 on customers C-20419 and C-20877', 'Today, 08:40', 'Shehani W.', Cc('Assigned'), B('Resolve', 'a-customer')],
        [S('Incomplete data', '', true), R('IBG-2026-01466', 'a-queue'), 'Engine number missing on bound request', 'Yesterday, 17:22', 'Ravindu K.', Cc('Assigned'), B('Resolve')],
        [S('Insurer API error', '', true), R('IBG-2026-01462', 'a-queue'), 'Binding call rejected: invalid chassis format', 'Yesterday, 15:05', 'Ravindu K.', Cc('Resolved'), B('View')],
      ], { seg: ['All', 'Pricing', 'API', 'Duplicates', 'Data'], segOn: 0, minW: '1000px' }),
    ],
  },

  'a-desk-new': {
    role: 'asib', active: 'desk',
    h: { pre: 'New desk submission', sub: 'Complex risks that are quoted by the desk, not by rate tables' },
    blocks: [
      { kind: 'tiles', title: 'Risk class', span: 12, on: 0, items: [['Property', 'Fire, allied perils, burglary', I.fire], ['Marine', 'Cargo, hull, inland transit', I.ship], ['Liability', 'Public, product, professional', I.scale], ['Engineering', 'Contractors all risks, machinery', I.gear], ['Medical', 'Group surgical and hospital', I.heart]] },
      form('Client and risk', '', [
        { id: 'cn', label: 'Client name', v: 'Ceylon Tea Traders (Pvt) Ltd' }, { id: 'br', label: 'Business registration No', v: 'PV 00087412' },
        { id: 'loc', label: 'Risk location', v: 'No. 18, Factory Road, Ekala, Ja-Ela', full: true },
        { id: 'si', label: 'Sum insured', pre: 'LKR', v: '420,000,000.00' }, { id: 'per', label: 'Period', v: '1 Jan 2027 – 31 Dec 2027' },
        { id: 'ch', label: 'Channel', select: true, v: 'Direct client', opts: ['Direct client', 'BOC Leasing · Colombo 02', 'Northgate Finance · Galle'] }, { id: 'ins', label: 'Approach insurers', select: true, v: 'Fairfirst, Orient and HNB General', opts: ['Fairfirst, Orient and HNB General', 'Fairfirst only'] },
        { id: 'desc', label: 'Risk description', area: true, full: true, v: 'Tea blending and packing warehouse, 3 buildings, sprinklered. Stock value peaks in March and September.' },
      ], { span: 8 }),
      form('Documents', 'Proposal, survey report, financials', [
        { id: 'd1', label: 'Proposal form', upload: true, file: 'Proposal_Ceylon_Tea_Traders.pdf', ext: 'PDF', s: '2.4 MB', full: true },
        { id: 'd2', label: 'Risk survey report', upload: true, file: 'Fire_survey_Ekala_2026.pdf', ext: 'PDF', s: '6.8 MB', full: true },
        { id: 'd3', label: 'More documents', upload: true, s: 'PDF, JPG, XLSX · max 20 MB each', full: true },
      ], { span: 4 }),
      btns([['Submit to desk', null, 'primary'], ['Save draft']]),
    ],
  },

  'a-desk-case': {
    role: 'asib', active: 'case',
    h: { pre: 'Desk case DSK-2026-0087', sub: 'Ceylon Tea Traders (Pvt) Ltd · Property · Fire and allied perils · LKR 420M' },
    blocks: [
      chk('Evaluation checklist', '4 of 6 complete', [['Occupancy and construction confirmed', 'Survey dated 12 Nov 2026', true], ['Sum insured basis verified', 'Reinstatement value, stock declared monthly', true], ['Fire protection', 'Sprinklers and hydrants, last service Sep 2026', true], ['Claims history, 5 years', 'One claim 2023, LKR 1.2M, settled', true], ['Reinsurance placement', 'Facultative needed above LKR 300M', false, 'Pending'], ['Client sign-off on terms', 'After comparison is approved', false, 'Pending']], { span: 6 }),
      tbl('Insurer terms', 'Received from insurers for this risk', ['Insurer', 'Rate', ['Premium (LKR)', 'r'], 'Excess', 'Status'], [
        [S('Fairfirst Insurance', '', true), '0.18%', '756,000.00', '5% of claim, min LKR 250k', Cc('Received')], [S('Orient Insurance', '', true), '0.16%', '672,000.00', '10% of claim, min LKR 300k', Cc('Received')], [S('HNB General Insurance', '', true), '—', '—', '—', Cc('Pending')],
      ], { span: 6, minW: '520px' }),
      form('Approved comparison', 'Upload the comparison signed off by the desk manager', [{ id: 'cmp', label: 'Comparison document', upload: true, s: 'PDF or XLSX · max 20 MB', full: true }, { id: 'cmpnote', label: 'Recommendation note', area: true, full: true, v: '', ph: 'Summary for the client' }]),
      btns([['Upload approved comparison', null, 'primary'], ['Chase HNB General Insurance']]),
    ],
  },

  'a-customers': {
    role: 'asib', active: 'cust',
    h: { pre: 'Customers & risks', sub: 'All customers across partners, with data-quality flags' },
    blocks: [
      bar('Search name, NIC, business reg no or mobile', [['All', 1], ['Possible duplicate'], ['Missing email'], ['Incomplete']], null),
      tbl('Customers', '', ['Customer', 'NIC / Business reg', 'Mobile', 'Partner', ['Vehicles', 'r'], ['Policies', 'r'], 'Flags'], [
        [R('Kasun Perera', 'a-customer'), '199012345678', '+94 77 456 7123', 'BOC Leasing · Colombo 02', '2', '2', { chips: ['Possible duplicate'] }],
        [R('Fathima Rizwan', 'a-customer'), '199578001234', '+94 71 220 9845', 'BOC Leasing · Colombo 02', '1', '1', { chips: ['Data OK'] }],
        [R('Kandy Agro Traders (Pvt) Ltd', 'a-customer'), 'PV 00123456', '+94 81 223 4410', 'BOC Leasing · Kandy City', '4', '3', { chips: ['Missing email'] }],
        [R('Ayesha Nanayakkara', 'a-customer'), '199845600123', '+94 76 118 2290', 'Harbour Leasing · Negombo', '1', '0', { chips: ['Incomplete', 'Missing email'] }],
        [R('Ceylon Tea Traders (Pvt) Ltd', 'a-customer'), 'PV 00087412', '+94 11 223 6600', 'Direct client', '0', '1', { chips: ['Data OK'] }],
        [R('Mohamed Imran', 'a-customer'), '198812300456', '+94 75 903 1182', 'BOC Leasing · Colombo 02', '1', '1', { chips: ['Data OK'] }],
      ], { hasHead: false, minW: '960px', foot: 'Showing 1–6 of 18,240 customers' }),
    ],
  },

  'a-customer': {
    role: 'asib', active: 'cust',
    h: { pre: 'Kasun Perera', sub: 'Customer C-20419 · NIC 199012345678 · since March 2023' },
    blocks: [
      ban('warn', 'Possible duplicate', 'Customer C-20877 "Kasun Perera" has the same NIC and mobile. Merge to keep one record.', { btn: 'Review and merge' }),
      kv('Customer', [['Name', 'Kasun Perera'], ['NIC', '199012345678'], ['Mobile', '+94 77 456 7123'], ['Email', 'kasun.perera@example.com'], ['Address', '42/1 Peradeniya Road, Kandy 20000'], ['Partner', 'BOC Leasing · Colombo 02']], { span: 4, kvMin: '150px' }),
      tbl('Linked vehicles', '', ['Vehicle', 'Registration', 'Chassis No', ['Value (LKR)', 'r'], 'Finance ref'], [[S('Toyota Aqua 2019', '', true), 'CAB-4521', 'NHP10-6789012', '8,500,000.00', 'LF/C02/2026/00418'], [S('Honda Dio 2020', '', true), 'BGJ-3371', 'JF31-1204478', '420,000.00', '—']], { span: 8, minW: '620px' }),
      tbl('Policies', '', ['Policy No', 'Insurer', 'Plan', 'Period', ['Premium (LKR)', 'r'], 'Payment'], [[S('B/MTR/26/004512', '', true), 'Orient Insurance', 'Comprehensive', '10 Dec 2026 – 9 Dec 2027', '252,875.00', Cc('Payment pending')], [S('C/MOT/25/49810', '', true), 'HNB General Insurance', 'Third Party', '3 Mar 2026 – 2 Mar 2027', '6,950.00', Cc('Paid')]], { span: 12, minW: '760px' }),
    ],
  },

  'a-policies': {
    role: 'asib', active: 'pol',
    h: { pre: 'Policies & renewals', sub: 'All policies issued through the gateway' },
    blocks: [
      bar('Search policy no, customer or registration', [['Insurer: All', 1, true], ['Partner: All', 0, true], ['Product: All', 0, true]], [['All policies', 'Renew in 7 days', '30 days', '60 days'], 2]),
      tbl('Renewal worklist', '214 policies expire in the next 30 days', ['Policy No', 'Customer', 'Partner', 'Insurer', 'Expires', ['Premium (LKR)', 'r'], 'Payment', ''], [
        [S('B/MTR/25/003118', '', true), 'Sanduni Peiris', 'BOC Leasing · Kandy City', 'Orient Insurance', '24 Dec 2026', '186,300.00', Cc('Paid'), B('Start renewal quote')],
        [S('A/MV/25/118204', '', true), 'Chaminda Herath', 'BOC Leasing · Colombo 02', 'Fairfirst Insurance', '29 Dec 2026', '142,880.00', Cc('Paid'), B('Start renewal quote')],
        [S('C/MOT/25/55190', '', true), 'Asanka Weerasinghe', 'Harbour Leasing · Negombo', 'HNB General Insurance', '2 Jan 2027', '331,050.00', Cc('Payment pending'), B('Start renewal quote')],
        [S('B/MTR/25/003402', '', true), 'Dilini Abeysekara', 'Northgate Finance · Galle', 'Orient Insurance', '5 Jan 2027', '118,760.00', Cc('Paid'), B('Start renewal quote')],
        [S('A/MV/25/118977', '', true), 'Mohamed Imran', 'BOC Leasing · Colombo 02', 'Fairfirst Insurance', '6 Jan 2027', '264,300.00', Cc('Overdue'), B('Start renewal quote')],
      ], { minW: '1060px', foot: 'Showing 5 of 214' }),
    ],
  },

  'a-payments': {
    role: 'asib', active: 'pay',
    h: { pre: 'Payment status', sub: 'Premium payments from partners to insurers' },
    blocks: [
      kpi('Pending', 'LKR 3.42M', '18 policies', I.clock, 'amber', 4), kpi('Paid this month', 'LKR 12.7M', '71 policies', I.check, 'green', 4), kpi('Overdue', 'LKR 1.06M', '6 policies · oldest 21 days', I.alert, 'red', 4),
      tbl('Policies', '', ['Policy No', 'Customer', 'Partner', 'Insurer', 'Due', ['Premium (LKR)', 'r'], 'Status', ''], [
        [S('A/MV/25/118977', '', true), 'Mohamed Imran', 'BOC Leasing · Colombo 02', 'Fairfirst Insurance', '29 Nov 2026', '264,300.00', Cc('Overdue'), B('Mark as paid')],
        [S('B/MTR/26/004471', '', true), 'Dilini Abeysekara', 'Northgate Finance · Galle', 'Orient Insurance', '2 Dec 2026', '118,760.00', Cc('Overdue'), B('Mark as paid')],
        [S('B/MTR/26/004512', '', true), 'Kasun Perera', 'BOC Leasing · Colombo 02', 'Orient Insurance', '10 Jan 2027', '252,875.00', Cc('Payment pending'), B('Mark as paid')],
        [S('C/MOT/25/55190', '', true), 'Asanka Weerasinghe', 'Harbour Leasing · Negombo', 'HNB General Insurance', '2 Jan 2027', '331,050.00', Cc('Payment pending'), B('Mark as paid')],
        [S('B/MTR/26/004498', '', true), 'Fathima Rizwan', 'BOC Leasing · Colombo 02', 'Orient Insurance', '4 Jan 2027', '298,400.00', Cc('Paid'), S('Paid 6 Dec', '', false)],
      ], { seg: ['All', 'Pending', 'Paid', 'Overdue'], segOn: 0, minW: '1000px' }),
    ],
  },

  'a-claims': {
    role: 'asib', active: 'clm',
    h: { pre: 'Claims', sub: 'Claims register for policies placed through ASIB', btn: { l: 'Register claim', icon: I.plus, disabled: true } },
    blocks: [
      bar('Search claim no, policy or customer', [['All', 1], ['Open'], ['Docs pending'], ['With insurer'], ['Settled']], [['30 days', '90 days', 'Year'], 1]),
      tbl('Claims', '', ['Claim No', 'Policy', 'Customer', 'Incident', 'Date', 'Insurer ref', 'Status', 'Next follow-up'], [
        [R('CLM-2026-0312', 'a-claim'), 'B/MTR/26/004487', 'Sanduni Peiris', 'Rear-end collision, Kandy Road', '2 Dec 2026', 'B-CL-88214', Cc('Docs pending'), '9 Dec 2026'],
        [R('CLM-2026-0309', 'a-claim'), 'A/MV/25/118204', 'Chaminda Herath', 'Windscreen damage', '28 Nov 2026', 'A-77120', Cc('With insurer'), '10 Dec 2026'],
        [R('CLM-2026-0301', 'a-claim'), 'C/MOT/25/55190', 'Asanka Weerasinghe', 'Flood damage, Kelaniya', '19 Nov 2026', 'C-2026-4411', Cc('With insurer'), '12 Dec 2026'],
        [R('CLM-2026-0294', 'a-claim'), 'B/MTR/26/004466', 'Gayan Perera', 'Side mirror theft', '12 Nov 2026', 'B-CL-87730', Cc('Settled'), '—'],
      ], { hasHead: false, minW: '1060px' }),
    ],
  },

  'a-claim': {
    role: 'asib', active: 'clm',
    h: { pre: 'Claim CLM-2026-0312', sub: 'Sanduni Peiris · Toyota Axio CAQ-7731 · policy B/MTR/26/004487', btn: { l: 'Log follow-up', icon: I.plus, disabled: true } },
    blocks: [
      kv('Incident', [['Date and time', '2 Dec 2026, 18:40'], ['Place', 'Kandy Road, Kadawatha'], ['Type', 'Rear-end collision'], ['Third party involved', 'Yes · WP CAD-1182'], ['Police report', 'Kadawatha · No 4471/26'], ['Estimated loss', 'LKR 385,000.00']], { span: 7, kvMin: '180px' }),
      kv('Insurer', [['Insurer', 'Orient Insurance'], ['Insurer claim ref', 'B-CL-88214'], ['Assessor', 'Assigned 3 Dec 2026'], ['Status', Cc('Docs pending')]], { span: 5, kvMin: '150px' }),
      chk('Document checklist', '3 of 5 received', [['Claim form', 'Signed by insured', true], ['Driving licence copy', 'Received 3 Dec', true], ['Police report', 'Received 3 Dec', true], ['Repair estimate', 'From authorised garage', false, 'Pending'], ['Photographs of damage', 'At least 6 photos', false, 'Pending']], { span: 6 }),
      tl('Follow-ups', [['Claim registered', '2 Dec 2026, 20:10 · Shehani W.', 'done'], ['Notified Orient Insurance', '3 Dec 2026, 09:02 · ref B-CL-88214', 'done'], ['Asked customer for estimate and photos', '5 Dec 2026 · SMS and call', 'done'], ['Next follow-up', '9 Dec 2026 · call customer', 'now']], { span: 6 }),
    ],
  },

  'a-reports': {
    role: 'asib', active: 'rep',
    h: { pre: 'Reports & MIS', sub: 'January to December 2026 · all branches', btn: { l: 'Export', icon: I.upload, disabled: true } },
    blocks: [
      kpi('Average turnaround', '1.6 days', 'Request to policy issued', I.clock, 'blue'), kpi('Conversion', '58%', 'Quotes that became policies', I.check, 'green'), kpi('Renewal retention', '79%', '+3 points on 2025', I.renew, 'teal'), kpi('Premium written', 'LKR 182.4M', '+14% on 2025', I.money, 'amber'),
      chart('Gross written premium', 'LKR millions, all insurers, 2026', { seg: ['Branch', 'Product', 'Insurer', 'Partner'], segOn: 2, series: [[12.1, 13.4, 12.8, 14.2, 15.0, 14.6, 15.9, 16.4, 15.7, 17.2, 16.8, 18.1], [11.0, 11.8, 11.6, 12.4, 13.1, 13.0, 13.8, 14.2, 13.9, 14.8, 14.6, 15.2]], names: ['2026', '2025'], max: 20, yl: ['20M', '15M', '10M', '5M', '0'], xl: MONTHS, tip: 10, tipLabel: 'November 2026', tipValue: 'LKR 16.8M · +15% on 2025' }),
      lst('By insurer', 'Share of premium written', [['A', 'Fairfirst Insurance', 'LKR 71.1M · 1,604 policies', '39%', null, null, null, '39%'], ['B', 'Orient Insurance', 'LKR 62.0M · 1,472 policies', '34%', null, null, null, '34%'], ['C', 'HNB General Insurance', 'LKR 49.3M · 1,118 policies', '27%', null, null, null, '27%']].map(L), { span: 6 }),
      lst('By partner', 'Top partners by premium', [['BC', 'BOC Leasing · Colombo 02', 'LKR 38.2M · conversion 62%', '21%', null, null, null, '21%'], ['BK', 'BOC Leasing · Kandy City', 'LKR 27.4M · conversion 59%', '15%', null, null, null, '15%'], ['NG', 'Northgate Finance · Galle', 'LKR 21.9M · conversion 54%', '12%', null, null, null, '12%'], ['HN', 'Harbour Leasing · Negombo', 'LKR 18.2M · conversion 51%', '10%', null, null, null, '10%']].map(L), { span: 6 }),
    ],
  },

  'a-users': {
    role: 'asib', active: 'usr',
    h: { pre: 'Users', sub: 'People who can sign in to the gateway', btn: { l: 'Add user', icon: I.plus, to: '/a/user-edit' } },
    blocks: [
      bar('Search name, mobile or organisation', [['All roles', 1], ['Partner'], ['Insurer'], ['ASIB']], null),
      tbl('Users', '', ['Name', 'Mobile', 'Role', 'Organisation', 'Branch', 'Status', ''], [
        [S('Nadeesha Fernando', 'nadeesha.f@bocleasing.example', true), '+94 77 312 4455', 'Partner', 'BOC Leasing', 'Colombo 02', Cc('Active'), B('Edit', 'a-user-edit')],
        [S('Dilan Jayasuriya', 'dilan.j@insurer-b.example', true), '+94 71 880 2231', 'Insurer', 'Orient Insurance', 'Motor underwriting', Cc('Active'), B('Edit', 'a-user-edit')],
        [S('Shehani Wickramasinghe', 'shehani.w@asib.example', true), '+94 76 445 9012', 'ASIB', 'ASIB', 'Motor desk', Cc('Active'), B('Edit', 'a-user-edit')],
        [S('Ravindu Kumarasinghe', 'ravindu.k@asib.example', true), '+94 70 214 7788', 'ASIB', 'ASIB', 'Desk', Cc('Active'), B('Edit', 'a-user-edit')],
        [S('Kamal Wijeratne', 'kamal.w@bocleasing.example', true), '+94 77 650 1194', 'Partner', 'BOC Leasing', 'Kandy City', Cc('Inactive'), B('Edit', 'a-user-edit')],
      ], { hasHead: false, minW: '940px', foot: 'Showing 1–5 of 342 users' }),
    ],
  },

  'a-user-edit': {
    role: 'asib', active: 'usr',
    h: { pre: 'Edit user', sub: 'Nadeesha Fernando · last signed in today, 08:52' },
    blocks: [
      form('Details', '', [
        { id: 'un', label: 'Full name', v: 'Nadeesha Fernando', full: true }, { id: 'um', label: 'Mobile', type: 'tel', v: '+94 77 312 4455', hint: 'Used for sign-in OTP' }, { id: 'ue', label: 'Email', type: 'email', v: 'nadeesha.f@bocleasing.example' },
        { id: 'ur', label: 'Role', seg: ['Partner', 'Insurer', 'ASIB'], on: 0, full: true },
        { id: 'uo', label: 'Organisation', select: true, v: 'BOC Leasing', opts: ['BOC Leasing', 'Northgate Finance', 'Harbour Leasing'] }, { id: 'ub', label: 'Branch', select: true, v: 'Colombo 02', opts: ['Colombo 02', 'Kandy City', 'Galle'] },
        { id: 'ua', label: 'Active', toggle: true, on: true, s: 'Inactive users cannot sign in', full: true },
      ], { span: 8 }),
      kv('Access for this role', [['Sees', 'Own organisation and branch only'], ['Can', 'Create quotes, send consent OTP, view policies'], ['Cannot', 'See other branches or insurer settings']], { span: 4, kvMin: '200px' }),
      btns([['Save user', null, 'primary'], ['Cancel', '/a/users']]),
    ],
  },

  'a-plans': {
    role: 'asib', active: 'plan',
    h: { pre: 'Plans, add-ons & questions', sub: 'What each insurer offers and when a quote stops or refers', btn: { l: 'Add plan', icon: I.plus, disabled: true } },
    blocks: [
      bar('Search plans', [['Fairfirst Insurance'], ['Orient Insurance', 1], ['HNB General Insurance']], [['Motor', 'Travel', 'Fire', 'Personal Accident'], 0]),
      tbl('Plans · Orient Insurance', '', ['Plan', 'Sum insured range (LKR)', 'Base rate', ['Excess (LKR)', 'r'], 'Status'], [[S('Comprehensive', '', true), '1,000,000 – 25,000,000', '2.50%', '25,000.00', Cc('Active')], [S('Third Party Fire & Theft', '', true), '500,000 – 10,000,000', '0.85%', '15,000.00', Cc('Active')], [S('Third Party', '', true), 'Fixed', 'LKR 6,950 flat', '—', Cc('Active')]], { span: 12, minW: '700px' }),
      tbl('Add-on covers', '', ['Add-on', 'Limit', ['Premium', 'r'], 'Status'], [[S('SRCC', '', true), 'Up to sum insured', '0.10%', Cc('Active')], [S('Terrorism', '', true), 'Up to sum insured', '0.08%', Cc('Active')], [S('Flood', '', true), 'Up to sum insured', '0.15%', Cc('Active')], [S('Personal Accident', '', true), 'LKR 500,000 per seat', 'LKR 1,200', Cc('Active')], [S('Windscreen', '', true), 'LKR 150,000', 'LKR 2,500', Cc('Active')], [S('Towing', '', true), 'LKR 25,000 per event', 'LKR 900', Cc('Inactive')]], { span: 6, minW: '480px' }),
      tbl('Pre-qualification questions', 'Outcome when the answer is No', ['Question', 'If No'], [['Does the driver hold a valid licence?', Cc('Stop quote')], ['Is the vehicle used only as stated, not for hire?', Cc('Stop quote')], ['Is the vehicle 15 years old or less?', Cc('Refer')], ['Are all drivers 25 or older?', Cc('Refer')], ['No claims in the last 3 years?', Cc('Refer')]], { span: 6, minW: '440px' }),
    ],
  },
};

export const STATIC_SCREENS = Object.keys(SC);

export function StaticScreen({ id }: { id: string }) {
  const def = SC[id];
  return (
    <Workspace role={def.role} active={def.active} h={def.h}>
      <Blocks blocks={def.blocks} screen={id} />
    </Workspace>
  );
}
