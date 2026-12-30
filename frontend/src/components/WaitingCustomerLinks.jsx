import { useState } from 'react';
import { Button, message } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import api from '../api/client';
import CustomerLinkActions from './CustomerLinkActions';
import { customerLinkTimeLeft, linkProduct } from '../utils/customerLink';

/** Links the agent sent that the customer has not submitted yet. They are not leads, so they are not counted. */
export default function WaitingCustomerLinks({ links, onRenewed }) {
  const [renewing, setRenewing] = useState(null);

  const renew = async (link) => {
    setRenewing(link._id);
    try {
      const { data } = await api.post(`/leads/customer-links/${link._id}/renew`);
      onRenewed(data);
      message.success('New link ready. Send it to your customer.');
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not make a new link');
    } finally {
      setRenewing(null);
    }
  };

  if (!links.length) return <div style={{ textAlign: 'center', color: '#94a3b8', padding: '40px 0' }}>No links waiting for a customer</div>;

  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', background: '#fff' }}>
      {links.map((link, i) => (
        <div key={link._id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px 16px', padding: '12px 16px', borderTop: i ? '1px solid #f1f5f9' : 'none' }}>
          <div style={{ flex: '1 1 200px', minWidth: 0 }}>
            <div style={{ fontWeight: 500, fontSize: 14, color: '#0f172a' }}>{link.customerName}</div>
            <div style={{ fontSize: 11, color: '#64748b' }}>{link.phone}</div>
            <div style={{ fontSize: 12, color: '#334155', marginTop: 2 }}>{linkProduct(link)}</div>
          </div>
          <div style={{ flex: '0 0 auto' }}>
            <span style={{ display: 'inline-block', padding: '3px 10px', borderRadius: 999, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', ...(link.expired ? { background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c' } : { background: '#fefce8', border: '1px solid #fde68a', color: '#a16207' }) }}>
              {link.expired ? 'Link expired' : 'Waiting for customer'}
            </span>
            {!link.expired && <div style={{ fontSize: 11, color: '#64748b', marginTop: 3, textAlign: 'center' }}>{customerLinkTimeLeft(link.expiresAt)}</div>}
          </div>
          {link.expired
            ? <Button icon={<ReloadOutlined />} loading={renewing === link._id} onClick={() => renew(link)}>Create new link</Button>
            : <CustomerLinkActions link={link} />}
        </div>
      ))}
    </div>
  );
}
