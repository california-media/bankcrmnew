const jwt = require('jsonwebtoken');

const EXPIRED = 'UAE PASS session expired, please sign in with UAE PASS again';

// Resolves uaepassSub/uaepassUuid/emiratesId for registration (POST /auth/register-agent and /register-agency).
// With a prefill JWT (issued by the UAE PASS callback) the UAE PASS sub and UUID are taken from the verified token,
// and so is emiratesId when the token carries one (a typed value is only a fallback). Without one, no UAE PASS id is
// set: a raw uaepassSub / uaepassUuid in the body is never trusted (2026-12-08; the website used to send the sub raw).
// The UUID is stored at sign-up for the UAE PASS assessment checklist ("UUID attribute is stored").
function resolveUaepassFields(body, secret) {
  if (body.uaepassPrefill) {
    try {
      const decoded = jwt.verify(body.uaepassPrefill, secret);
      if (!decoded || decoded._uaepass !== true) return { error: EXPIRED };
      return {
        uaepassSub: decoded.sub,
        ...(decoded.uuid ? { uaepassUuid: decoded.uuid } : {}),
        ...(decoded.title ? { uaepassTitle: decoded.title } : {}),
        emiratesId: decoded.emiratesId || body.emiratesId,
      };
    } catch (e) {
      return { error: EXPIRED };
    }
  }
  return { emiratesId: body.emiratesId };
}

// Same rule; kept as the name POST /auth/register-agency uses.
const resolveVerifiedUaepass = resolveUaepassFields;

module.exports = { resolveUaepassFields, resolveVerifiedUaepass };
