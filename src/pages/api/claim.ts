import type { APIRoute } from 'astro';
import { requestHandleClaim } from '../../lib/repo/auth';
import { isMailConfigured, sendMail } from '../../lib/mail';
import { ANON_COOKIE } from '../../lib/prefs';

/**
 * Request a handle claim.
 *
 * The link goes out by email when a mailer is configured. When none is, the
 * page shows the link on screen instead — stated plainly in the UI rather
 * than dressed up as a working confirmation email.
 */
export const POST: APIRoute = async ({ request, cookies }) => {
  const origin = request.headers.get('origin');
  if (
    (origin !== null && origin !== new URL(request.url).origin) ||
    request.headers.get('sec-fetch-site') === 'cross-site'
  ) {
    return new Response('Request a claim from this site.', { status: 403 });
  }

  const form = await request.formData().catch(() => null);
  const handle = form?.get('handle');
  const email = form?.get('email');
  // The submitted hidden field cannot establish ownership of another browser's
  // notes. Visiting /write sets this cookie before the form can be submitted.
  const anonId = cookies.get(ANON_COOKIE)?.value ?? '';

  const site = new URL(request.url);
  const wantsHtml = (request.headers.get('accept') ?? '').includes('text/html');
  const fail = (message: string, status: number) => {
    if (!wantsHtml) return new Response(message, { status });
    const errUrl = new URL('/write', site);
    errUrl.searchParams.set('claimError', message);
    errUrl.hash = 'handle';
    return Response.redirect(errUrl, 303);
  };

  if (typeof handle !== 'string' || typeof email !== 'string') {
    return fail('Missing handle or email.', 400);
  }
  if (!anonId) {
    return fail('Enable cookies and reload the write page before requesting a claim.', 400);
  }

  const result = await requestHandleClaim({ handle, email, anonId, allowExisting: isMailConfigured() });
  if (!result.ok) {
    return fail(result.error, 400);
  }

  const link = new URL(`/claim/${result.token}`, site).href;
  const cleanHandle = handle.trim().toLowerCase();

  // If the mailer is configured, the link travels by email and the page must
  // not also print it — a claim link on screen is a claim link anyone reading
  // over a shoulder can use. If sending fails, say so; do not pretend.
  let mailed = false;
  if (isMailConfigured()) {
    const sent = await sendMail({
      to: email.trim().toLowerCase(),
      subject: `Claim @${cleanHandle} on Strata`,
      text: [
        `Someone — hopefully you — asked to claim the handle @${cleanHandle}.`,
        '',
        `Open this link within 20 minutes to attach it to your notes:`,
        link,
        '',
        'If that was not you, ignore this. The handle stays unclaimed.',
      ].join('\n'),
    });
    if (!sent.ok) {
      console.error('[strata] claim email failed:', sent.error);
      /* Distinguish the two failures that look identical to the reader, because
         only one of them is worth retrying.
           - an unverified *sender* (Resend: "The <domain> domain is not
             verified") is ours to fix; telling the writer to try again would
             send them round the loop forever.
           - anything else is usually the address they typed, which they can fix.
         Matched on "not verified" specifically: an earlier version also matched
         the bare word "domain", which caught Resend's sandbox message about the
         recipient ("use our testing email address instead of domains like
         example.com") and wrongly blamed our sender for a bad address. */
      const senderProblem = /not verified|unverified/i.test(sent.error);
      return fail(
        senderProblem
          ? 'Your claim is recorded, but this site cannot send email yet — the sending address is not verified. Nothing was lost: ask again once mail is working.'
          : 'The claim was recorded but the email could not be sent. Check the address, or ask for a new link and try again.',
        502,
      );
    }
    mailed = true;
  }

  if (!mailed) {
    console.log('[strata] claim link issued:', link);
  }

  const url = new URL('/write', site);
  // Without mail the token is the only way back to the claim, so it travels
  // in the URL. With mail it never touches the page.
  if (!mailed) url.searchParams.set('claim', result.token);
  else url.searchParams.set('mailed', cleanHandle);
  url.hash = 'handle';
  return Response.redirect(url, 303);
};

export const GET: APIRoute = ({ redirect }) => redirect('/write#handle', 303);
