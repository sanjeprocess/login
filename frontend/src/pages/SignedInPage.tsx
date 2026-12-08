import { Layout } from '../components/Layout';
import { SecTitle } from '../components/ui';

/** Where an insurer lands after /login with no next: their screens open from the email links. */
export function SignedInPage() {
  return (
    <Layout hero={{ eyebrow: 'Motor Insurance Gateway', title: 'You’re signed in.', lede: 'Open the link in your email to respond to a request.' }}>
      <div className="aside">
        <SecTitle title="Signed in" num="–" desc="Insurer screens open from the links WorkHub24 emails you." />
      </div>
      <div className="form">
        <p className="hint" style={{ margin: 0 }}>
          Your sign-in lasts 30 minutes, so the request links open without asking again.
        </p>
      </div>
    </Layout>
  );
}
