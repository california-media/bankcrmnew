// Lead Detail: a clawed-back lead (lead.clawedBackAt set). The backend refuses
// every change on it ("This lead was clawed back"), so the page hides those actions.

export const isClawedBack = (lead) => !!lead?.clawedBackAt;

// "Clawed back on {date}: {reason}", the same wording as the app's clawbackNote.
// ": reason" is left out when there is none. null when the lead is not clawed back.
export function clawbackNote(lead, formatDate) {
  if (!isClawedBack(lead)) return null;
  const date = formatDate(lead.clawedBackAt);
  const reason = String(lead.clawbackReason ?? '').trim();
  return reason ? `Clawed back on ${date}: ${reason}` : `Clawed back on ${date}`;
}

const aedText = (n) => `AED ${Number(n || 0).toLocaleString()}`;

/**
 * Agency owner's Clawback confirm text, from `lead.clawback`
 * ({ refund, refundToDebt, netted, fromWallet, owe, paidByAgency }; a missing amount counts as 0).
 * paidByAgency: the agency has paid MySilah for this lead (its payment status, or the
 * lead is on a paid invoice); when not, nothing comes back, the lead leaves its bill.
 * refundToDebt: part of the refund that repays the agency's existing clawback debt.
 * fromWallet: taken from the agency's current wallet at clawback; owe: what is still
 * owed after that, taken from money added to its wallet later.
 */
export function clawbackConfirmText(info) {
  const refund = Number(info?.refund) || 0;
  const refundToDebt = Math.min(Number(info?.refundToDebt) || 0, refund);
  const netted = Number(info?.netted) || 0;
  const fromWallet = Number(info?.fromWallet) || 0;
  const owe = Number(info?.owe) || 0;
  const paid = !!info?.paidByAgency;
  const lines = [paid
    ? "The agent's reward for this lead is taken back."
    : "The agent's reward for this lead is cancelled."];
  if (refund > 0) {
    if (refundToDebt >= refund) lines.push(`Your ${aedText(refund)} refund pays your clawback debt.`);
    else if (refundToDebt > 0) lines.push(`${aedText(refund)} goes back to your wallet; ${aedText(refundToDebt)} of it pays your clawback debt.`);
    else lines.push(`${aedText(refund)} goes back to your wallet.`);
  } else if (!paid) lines.push('The lead is taken off your bill.');
  if (netted > 0) lines.push(`${aedText(netted)} is kept to cover the reward you received.`);
  if (fromWallet > 0) lines.push(`${aedText(fromWallet)} will be taken from your wallet to cover the reward you received.`);
  if (owe > 0) lines.push(`You will owe ${aedText(owe)}; it will be taken from your wallet as money comes in.`);
  return lines.join(' ');
}

/**
 * Agency owner: why a lead can't be clawed back (`lead.clawback.reason`, e.g. "Wait until
 * admin confirms your payment for this lead"), shown where the Clawback button would be.
 * null when clawback doesn't apply to the lead (no `clawback`), is allowed, has no reason,
 * or the lead is already clawed back.
 */
export function clawbackBlockedReason(lead) {
  const info = lead?.clawback;
  if (!info || info.allowed || isClawedBack(lead)) return null;
  return String(info.reason ?? '').trim() || null;
}
