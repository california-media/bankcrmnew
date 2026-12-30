import { useEffect, useState } from 'react';
import { Table, message } from 'antd';
import { ArrowRightOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import api from '../../../api/client';
import { withDirham } from '../../../utils/dirham';
import { historyRow } from '../../../utils/smallAgencyRates';

const Change = ({ label, from, to }) => (
  <div style={{ padding: '2px 0', whiteSpace: 'normal' }}>
    {label && <span style={{ color: '#64748b' }}>{label}: </span>}
    {from && (
      <>
        <span style={{ color: '#94a3b8' }}>{withDirham(from)}</span>
        <ArrowRightOutlined style={{ fontSize: 10, color: '#94a3b8', margin: '0 6px' }} />
      </>
    )}
    <span style={{ fontWeight: 600, color: '#0f172a' }}>{withDirham(to)}</span>
  </div>
);

const COLUMNS = [
  { title: 'When', dataIndex: 'createdAt', width: 140, render: (d) => <span style={{ whiteSpace: 'nowrap' }}>{dayjs(d).format('DD MMM YYYY, HH:mm')}</span> },
  { title: 'Who', dataIndex: 'byName', width: 130 },
  {
    title: 'What',
    width: 180,
    render: (_, r) => (
      <div style={{ maxWidth: 200, whiteSpace: 'normal' }}>
        <div style={{ fontWeight: 600 }}>{r.subject}</div>
        {r.type && <div style={{ fontSize: 12, color: '#94a3b8' }}>{r.type}</div>}
      </div>
    ),
  },
  { title: 'Change', render: (_, r) => <div style={{ minWidth: 260, maxWidth: 420 }}>{r.lines.map((line, i) => <Change key={i} {...line} />)}</div> },
];

/** Who changed the agreed amounts, the slabs and the permission, newest first. */
export default function HistoryTab({ agencyId }) {
  const [rows, setRows] = useState(null);

  useEffect(() => {
    let stale = false;
    api.get(`/small-agencies/${agencyId}/history`)
      .then((res) => { if (!stale) setRows(res.data.map(historyRow)); })
      .catch((err) => { if (!stale) { setRows([]); message.error(err.response?.data?.message || 'Could not load the history'); } });
    return () => { stale = true; };
  }, [agencyId]);

  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
      <Table
        size="small"
        rowKey="_id"
        loading={!rows}
        dataSource={rows || []}
        columns={COLUMNS}
        pagination={{ pageSize: 20, size: 'small', hideOnSinglePage: true }}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: 'Nothing was changed yet' }}
      />
    </div>
  );
}
