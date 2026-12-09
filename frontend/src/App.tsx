import { Navigate, Route, Routes } from 'react-router-dom';
import { BindingPage } from './pages/BindingPage';
import { ComparePage } from './pages/ComparePage';
import { NotFoundPage } from './pages/HomePage';
import { InsurerResponsePage } from './pages/InsurerResponsePage';
import { LoginPage } from './pages/LoginPage';
import { SignedInPage } from './pages/SignedInPage';
import { RequireFinance, RequireRole } from './components/RequireFinance';
import { PaymentPage } from './pages/PaymentPage';
import { StartRequestPage } from './pages/StartRequestPage';
import { useAppSession } from './lib/session';
import { defaultLanding } from './lib/safeNext';
import { QuoteWizard } from './gateway/QuoteWizard';
import { PartnerHome, PartnerPolicies, PartnerRequests } from './gateway/screens/partner';
import { PolicyDetail, RequestDetail } from './gateway/screens/shared';
import { InsurerBindingApprove, InsurerBindings, InsurerHome, InsurerPolicies, InsurerPolicyDetail, InsurerReferral, InsurerReferrals, InsurerUpload, InsurerUploads } from './gateway/screens/insurer';
import { AsibAudit, AsibOverview, AsibPartners, AsibPricing, AsibQueue, AsibRequestDetail } from './gateway/screens/asib';
import { STATIC_SCREENS, StaticScreen } from './gateway/screens/static';
import { PartnerDashboardScreen } from './gateway/screens/dashboard';
import { isManagement, type Role } from './gateway/Workspace';

/** "/": the signed-in user's workspace home, or /login. */
function Home() {
  const { session } = useAppSession();
  return <Navigate to={session ? defaultLanding(session.user.role, session.user.access) : `/login?next=${encodeURIComponent('/')}`} replace />;
}

const as = (role: Role, el: JSX.Element) => <RequireRole role={role}>{el}</RequireRole>;

/** Branch screens (home, quoting, requests): partner management ("All branches") goes to the dashboard. */
function BranchOnly({ children }: { children: JSX.Element }) {
  const { session } = useAppSession();
  if (session && isManagement(session.user)) return <Navigate to="/p/dashboard" replace />;
  return children;
}
const branch = (el: JSX.Element) => as('finance', <BranchOnly>{el}</BranchOnly>);

/**
 * Routes.
 * Gateway v2 workspaces (docs/design/Insurance-Brokers-Gateway.html):
 *   Partner /p/... and /quote, Insurer /i/..., ASIB /a/... (each needs a session of that role;
 *   without one the screen sends the user to /login?next=<this screen>).
 * Front door: /login (User ID or mobile) -> ?next= or the role's home (/p/home, /i/home, /a/overview).
 * Earlier WF-01 webform screens, still reachable from WorkHub24 email links:
 *   /insurer/respond, /finance/compare, /insurer/binding, /insurer/payment (?req=<Request No>), /start.
 */
export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signed-in" element={<SignedInPage />} />
      <Route path="/" element={<Home />} />

      {/* Partner (finance user) */}
      <Route path="/p/home" element={branch(<PartnerHome />)} />
      <Route path="/quote" element={branch(<QuoteWizard />)} />
      <Route path="/p/requests" element={branch(<PartnerRequests />)} />
      <Route path="/p/requests/:no" element={as('finance', <RequestDetail role="finance" />)} />
      <Route path="/p/policies" element={as('finance', <PartnerPolicies />)} />
      <Route path="/p/policies/:no" element={as('finance', <PolicyDetail role="finance" />)} />
      <Route path="/p/dashboard" element={as('finance', <PartnerDashboardScreen />)} />

      {/* Insurer */}
      <Route path="/i/home" element={as('insurer', <InsurerHome />)} />
      <Route path="/i/referrals" element={as('insurer', <InsurerReferrals />)} />
      <Route path="/i/referrals/:no" element={as('insurer', <InsurerReferral />)} />
      <Route path="/i/bindings" element={as('insurer', <InsurerBindings />)} />
      <Route path="/i/bindings/:no" element={as('insurer', <InsurerBindingApprove />)} />
      <Route path="/i/uploads" element={as('insurer', <InsurerUploads />)} />
      <Route path="/i/uploads/:no" element={as('insurer', <InsurerUpload />)} />
      <Route path="/i/requests/:no" element={as('insurer', <RequestDetail role="insurer" />)} />
      <Route path="/i/policies" element={as('insurer', <InsurerPolicies />)} />
      <Route path="/i/policies/:no" element={as('insurer', <InsurerPolicyDetail />)} />

      {/* ASIB */}
      <Route path="/a/overview" element={as('asib', <AsibOverview />)} />
      <Route path="/a/queue" element={as('asib', <AsibQueue />)} />
      <Route path="/a/requests/:no" element={as('asib', <AsibRequestDetail />)} />
      <Route path="/a/policies/:no" element={as('asib', <PolicyDetail role="asib" />)} />
      <Route path="/a/partners" element={as('asib', <AsibPartners />)} />
      <Route path="/a/pricing" element={as('asib', <AsibPricing />)} />
      <Route path="/a/audit" element={as('asib', <AsibAudit />)} />
      {STATIC_SCREENS.filter((id) => id.startsWith('a-')).map((id) => (
        <Route key={id} path={`/a/${id.slice(2)}`} element={as('asib', <StaticScreen id={id} />)} />
      ))}

      {/* Earlier WF-01 webform (email links) */}
      <Route path="/start" element={<RequireFinance><StartRequestPage /></RequireFinance>} />
      <Route path="/insurer/respond" element={<InsurerResponsePage />} />
      <Route path="/finance/compare" element={<ComparePage />} />
      <Route path="/insurer/binding" element={<BindingPage />} />
      <Route path="/insurer/payment" element={<PaymentPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
