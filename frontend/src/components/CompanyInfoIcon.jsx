import { useState } from 'react';
import { Popover, Tag } from 'antd';
import { InfoCircleOutlined, LoadingOutlined } from '@ant-design/icons';
import api from '../api/client';

// Admin / agency only: an ⓘ next to a lead's company that shows that
// company's banks, categories and notes from the admin company list.
// Loaded the first time it is opened.
const muted = { fontSize: 13, color: '#64748b' };

export default function CompanyInfoIcon({ name }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const onOpenChange = async (open) => {
    if (!open || data || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const res = await api.get('/companies/details', { params: { name } });
      setData(res.data);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  let content;
  if (loading) content = <div style={muted}><LoadingOutlined style={{ marginRight: 8 }} />Loading…</div>;
  else if (failed) content = <div style={muted}>Could not load company details.</div>;
  else if (!data) content = null;
  else if (!data.found) content = <div style={muted}>This company is not in the company list.</div>;
  else if (!data.banks.length) content = <div style={muted}>No bank details saved for this company.</div>;
  else {
    content = (
      <div style={{ maxHeight: 320, overflowY: 'auto' }}>
        {data.banks.map((b, i) => (
          <div key={i} style={{ padding: '8px 0', borderTop: i ? '1px solid #f1f5f9' : 'none' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ fontWeight: 600, color: '#334155' }}>{b.bankName || 'No bank'}</span>
              {b.category && <Tag color="purple" style={{ margin: 0 }}>{b.category}</Tag>}
            </div>
            {b.notes && <div style={{ ...muted, fontSize: 12, marginTop: 2 }}>{b.notes}</div>}
          </div>
        ))}
      </div>
    );
  }

  return (
    <Popover
      trigger="click"
      placement="bottomLeft"
      title={data?.found ? data.name : name}
      content={<div style={{ width: 300, maxWidth: '80vw' }}>{content}</div>}
      onOpenChange={onOpenChange}
    >
      <InfoCircleOutlined
        role="button"
        aria-label="Company details"
        style={{ marginLeft: 6, color: '#7c3aed', cursor: 'pointer', fontSize: 13 }}
      />
    </Popover>
  );
}
