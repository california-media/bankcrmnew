import { Tag, Tooltip } from 'antd';
import { InfoCircleOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { CLAWED_BACK } from './leadViews';
import { clawbackNote } from './leadClawback';
import { aed, withDirham } from './dirham';

// Red "Clawed back" tag for lead lists; hovering shows when and why.
export default function ClawedBackTag({ lead, style }) {
  return (
    <Tooltip title={clawbackNote(lead, (d) => dayjs(d).format('D MMM YYYY')) || undefined}>
      <Tag color={CLAWED_BACK.color} style={{ margin: 0, ...style }}>{CLAWED_BACK.label}</Tag>
    </Tooltip>
  );
}

// Agency owner: small grey note where the Clawback button would be, saying why the lead
// can't be clawed back (`clawbackBlockedReason(lead)`). Nothing when there's no reason.
export function ClawbackBlockedNote({ reason, style }) {
  if (!reason) return null;
  return (
    <span style={{ fontSize: 11, color: '#94a3b8', lineHeight: 1.4, ...style }}>
      <InfoCircleOutlined style={{ marginRight: 4 }} />{reason}
    </span>
  );
}

// Small grey lines under a wallet credit (agency top-up or payout overage) when part of it
// repaid the agency's clawback debt (`clawbackRepaid`) instead of reaching the wallet: the
// record's `walletNote`, else "AED X used for clawback debt". With `creditedAmount` (an
// approved top-up), also says how much of it reached the wallet. Nothing when none repaid.
export function ClawbackRepaidNote({ record, creditedAmount }) {
  const repaid = Number(record?.clawbackRepaid) || 0;
  if (repaid <= 0) return null;
  const style = { fontSize: 11, color: '#94a3b8', lineHeight: 1.4 };
  const added = creditedAmount == null ? null : Math.max(0, (Number(creditedAmount) || 0) - repaid);
  return (
    <>
      <div style={style}>{record.walletNote ? withDirham(record.walletNote) : <>{aed(repaid)} used for clawback debt</>}</div>
      {added != null && <div style={style}>{added > 0 ? <>{aed(added)} added to wallet</> : 'Nothing added to wallet'}</div>}
    </>
  );
}
