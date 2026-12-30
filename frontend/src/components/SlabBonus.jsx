import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Col, Progress, Row, Skeleton, Table, Tag, Typography } from 'antd';
import { BankOutlined, CreditCardOutlined, FundOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import api from '../api/client';
import { aed, withDirham } from '../utils/dirham';
import { bonusNotes, bonusStatus, countingRule, extraText, progressPercent, progressText, slabRows, volumeText } from '../utils/slabBonus';

const TYPES = {
  credit_card: { title: 'Credit Cards', icon: <CreditCardOutlined />, column: 'Cards in the month' },
  loan: { title: 'Loans', icon: <FundOutlined />, column: 'Loan total of the month' },
  account: { title: 'Accounts', icon: <BankOutlined />, column: 'Accounts in the month' },
};
const monthName = (month) => dayjs(`${month}-01`).format('MMMM YYYY');
const label = { fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.8, color: '#94a3b8' };

/** One product type this month: how much counts, the slab reached and the way to the next one. */
function CurrentSlab({ row }) {
  const type = TYPES[row.productType];
  const hasExtra = row.reached?.extra > 0;
  return (
    <div style={{ borderRadius: 14, border: '1px solid #ede9fe', borderTop: '3px solid #7C3AED', background: '#fff', boxShadow: '0 4px 16px rgba(15,23,42,0.08)', padding: '16px 18px', height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
        <div>
          <div style={label}><span style={{ color: '#7C3AED', marginRight: 6 }}>{type.icon}</span>{type.title}</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#1e293b', lineHeight: 1.2, marginTop: 6 }}>{withDirham(volumeText(row))}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={label}>Bonus so far</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: row.total > 0 ? '#16a34a' : '#94a3b8', lineHeight: 1.2, marginTop: 6 }}>{aed(row.total)}</div>
        </div>
      </div>
      <Tag color={hasExtra ? 'green' : 'default'} style={{ margin: 0 }}>
        {hasExtra ? withDirham(extraText(row.reached.extra, row.productType)) : 'No extra yet'}
      </Tag>
      <Progress percent={progressPercent(row)} showInfo={false} strokeColor={row.next ? '#7C3AED' : '#16a34a'} style={{ margin: '10px 0 2px' }} />
      <div style={{ fontSize: 13, color: '#475569', fontWeight: 600, marginBottom: 12 }}>{withDirham(progressText(row))}</div>
      <Table
        size="small"
        pagination={false}
        dataSource={slabRows(row)}
        onRow={(slab) => ({ style: slab.reached ? { background: '#f3e8ff', fontWeight: 600 } : {} })}
        columns={[
          { title: type.column, dataIndex: 'range', render: withDirham },
          { title: 'Extra', dataIndex: 'extra', align: 'right', render: withDirham },
        ]}
      />
      <div style={{ fontSize: 12, color: '#64748b', marginTop: 8 }}>{countingRule(row.countFrom, row.productType)}</div>
    </div>
  );
}

const earlierColumns = [
  { title: 'Month', dataIndex: 'month', render: (v) => <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{monthName(v)}</span> },
  { title: 'Type', dataIndex: 'productType', render: (v) => TYPES[v].title },
  { title: 'Total', render: (_, row) => withDirham(volumeText(row)) },
  { title: 'Slab reached', render: (_, row) => withDirham(extraText(row.reached?.extra, row.productType)) },
  { title: 'Bonus', dataIndex: 'total', align: 'right', render: (v) => <span style={{ fontWeight: 700, color: v > 0 ? '#7C3AED' : '#94a3b8' }}>{aed(v)}</span> },
  { title: 'Status', render: (_, row) => <Tag color={bonusStatus(row).color}>{bonusStatus(row).label}</Tag> },
  {
    title: 'Sent to you',
    align: 'right',
    render: (_, row) => (row.paid ? (
      <div>
        <span style={{ fontWeight: 700, color: '#16a34a' }}>{aed(row.paid.amountSent)}</span>
        {bonusNotes(row).map((note) => <div key={note} style={{ fontSize: 11, color: '#dc2626' }}>{withDirham(note)}</div>)}
      </div>
    ) : '—'),
  },
  { title: 'Paid on', render: (_, row) => (row.paid?.paidAt ? new Date(row.paid.paidAt).toLocaleDateString() : '—') },
];

/** A small agency's monthly slab bonus. Shows nothing when no slabs are set and none were before. */
export default function SlabBonus() {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    api.get('/small-agencies/mine/slab-bonus').then((r) => setData(r.data)).catch(() => setFailed(true));
  }, []);
  useEffect(() => { load(); }, [load]);

  if (failed) {
    return (
      <Alert
        type="warning" showIcon style={{ marginBottom: 24, borderRadius: 10 }}
        message="Your slab bonus could not be loaded."
        action={<Button size="small" onClick={() => { setFailed(false); load(); }}>Retry</Button>}
      />
    );
  }
  if (!data) return <Skeleton active paragraph={{ rows: 3 }} style={{ marginBottom: 24 }} />;
  const { currentMonth, current, earlier } = data;
  if (!current.length && !earlier.length) return null;

  return (
    <div style={{ marginBottom: 24 }}>
      <div style={{ marginBottom: 12 }}>
        <Typography.Title level={5} style={{ margin: 0, fontWeight: 600 }}>Slab Bonus</Typography.Title>
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          {current.length
            ? `Extra for the leads approved in ${monthName(currentMonth)}: yours and your agents'. MySilah pays it after the month ends.`
            : 'No slab bonus is set for this month.'}
        </Typography.Text>
      </div>

      {current.length > 0 && (
        <Row gutter={[16, 16]}>
          {current.map((row) => <Col key={row.key} xs={24} md={12} xl={24 / Math.max(2, current.length)}><CurrentSlab row={row} /></Col>)}
        </Row>
      )}

      {earlier.length > 0 && (
        <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0', overflow: 'hidden', marginTop: 16 }}>
          <div style={{ fontWeight: 600, fontSize: 13, padding: '12px 16px' }}>Earlier months</div>
          <Table
            size="small" rowKey="key" dataSource={earlier} columns={earlierColumns}
            scroll={{ x: 'max-content' }} pagination={{ pageSize: 6, size: 'small', hideOnSinglePage: true }}
          />
        </div>
      )}
    </div>
  );
}
