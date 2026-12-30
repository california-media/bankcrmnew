import { Button, message } from 'antd';
import { CopyOutlined, WhatsAppOutlined } from '@ant-design/icons';
import { customerLinkUrl, customerLinkWhatsApp } from '../utils/customerLink';

/** Copy / WhatsApp buttons for a customer link. */
export default function CustomerLinkActions({ link, size = 'middle' }) {
  const copy = () => navigator.clipboard.writeText(customerLinkUrl(link.token))
    .then(() => message.success('Link copied'), () => message.error('Could not copy the link'));
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <Button size={size} icon={<CopyOutlined />} onClick={copy}>Copy link</Button>
      <Button size={size} icon={<WhatsAppOutlined style={{ color: '#16a34a' }} />} href={customerLinkWhatsApp(link)} target="_blank" rel="noreferrer">WhatsApp</Button>
    </div>
  );
}
