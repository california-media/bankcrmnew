import { aed } from '../../utils/dirham';

/** In the Disbursed window of a loan: the server does not let the amount be changed after it. */
export default function FinalLoanAmount({ lead }) {
  const missing = !(lead?.loanAmount > 0);
  return (
    <div style={{ marginBottom: 16, padding: '12px 14px', borderRadius: 10, background: missing ? '#fef2f2' : '#fffbeb', border: `1px solid ${missing ? '#fecaca' : '#fde68a'}` }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.6 }}>Loan Amount</div>
      {missing ? (
        <div style={{ fontSize: 13, color: '#b91c1c', marginTop: 2 }}>
          This loan has no amount, so no commission can be worked out. Cancel and enter it first: it cannot be changed afterwards.
        </div>
      ) : (
        <>
          <div style={{ fontSize: 20, fontWeight: 700, color: '#0f172a' }}>{aed(lead.loanAmount)}</div>
          <div style={{ fontSize: 13, color: '#92400e', marginTop: 2 }}>Is this the final loan amount? It cannot be changed afterwards.</div>
        </>
      )}
    </div>
  );
}
