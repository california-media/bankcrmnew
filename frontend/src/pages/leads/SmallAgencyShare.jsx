import { Tag } from 'antd';
import { overrideStatusTag, shareTakenBack } from '../../utils/clawback';
import { isOwnLead, personName } from '../../utils/leadPartner';
import { tierForSalary, sortTiers } from '../../utils/salaryTiers';
import { aed } from '../../utils/dirham';

const caption = { fontSize: 10, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.5 };
const note = { fontSize: 11, color: '#888', marginTop: 3 };

// The amounts agreed with the agency on the day the lead was sent (super and
// finance admin only: the server leaves them out for everybody else).
const SavedAmounts = ({ lead }) => {
  const levels = sortTiers(lead.smallAgencyRate?.brackets);
  if (!levels.length) return null;
  const amount = (n) => (lead.productType === 'loan' ? `${Number(n || 0)}%` : aed(n));
  const used = tierForSalary(levels, lead.customerSalary) || levels[0];
  const cell = { padding: '4px 6px', textAlign: 'right' };
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ ...caption, marginBottom: 4 }}>Amounts saved with this lead</div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr style={{ color: '#64748b', background: '#f8fafc' }}>
            <th style={{ ...cell, textAlign: 'left', fontWeight: 600 }}>Salary from</th>
            <th style={{ ...cell, fontWeight: 600 }}>Agency gets</th>
            <th style={{ ...cell, fontWeight: 600 }}>Its agents get</th>
          </tr>
        </thead>
        <tbody>
          {levels.map((l) => (
            <tr key={l.minimumSalary} style={{ borderTop: '1px solid #f1f5f9', fontWeight: l === used ? 700 : 400, color: l === used ? '#0f172a' : '#94a3b8' }}>
              <td style={{ ...cell, textAlign: 'left' }}>{aed(l.minimumSalary)}</td>
              <td style={cell}>{amount(l.total)}</td>
              <td style={cell}>{amount(l.agentAmount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** Lead details, admin only: what the small agency of this lead gets for it. */
export default function SmallAgencyShare({ lead }) {
  const { agencyOverrideStatus: status, agencyOverridePaidAt: paidAt } = lead;
  const settled = ['approved', 'disbursed'].includes(lead.status) || (status && status !== 'none');
  const tag = overrideStatusTag(status);
  return (
    <div>
      <div style={{ fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 2 }}>
        Small Agency: {personName({ ...lead.smallAgency, isSmallAgency: true })}
      </div>
      {isOwnLead(lead) ? (
        <div style={note}>Its own lead: the payout above is its full amount.</div>
      ) : !settled ? (
        <div style={note}>{lead.status === 'rejected' ? 'Nothing is due, the lead was rejected.' : 'Its share is worked out when the lead is approved.'}</div>
      ) : (
        <>
          <div style={caption}>Its share</div>
          <div style={{ fontSize: 20, fontWeight: 700, color: '#0f172a' }}>{aed(lead.agencyOverrideAmount)}</div>
          {status && status !== 'none' && <Tag color={tag.color} style={{ marginTop: 4 }}>{tag.label}</Tag>}
          {shareTakenBack(lead) > 0 && <div style={{ ...note, color: '#dc2626' }}>{aed(shareTakenBack(lead))} taken back</div>}
          {paidAt && status !== 'pending' && <div style={note}>Paid {new Date(paidAt).toLocaleDateString()}</div>}
        </>
      )}
      <SavedAmounts lead={lead} />
    </div>
  );
}
