// The step buttons of an approved card lead. They depend on what its bank asks for:
// CPV and Activation unless the bank has them switched off, Spend only when switched on.
export function getCardActions(lead) {
  if (lead?.status !== 'approved') return { cpv: false, activate: false, spend: false, canDisburse: false };
  const { bank } = lead;
  const cpv = bank?.hasCpv !== false && !lead.cpvDone;
  const activate = bank?.hasActivation !== false && !lead.activateDone;
  return { cpv, activate, spend: !!bank?.hasSpend && !lead.spendDone, canDisburse: !cpv && !activate };
}
