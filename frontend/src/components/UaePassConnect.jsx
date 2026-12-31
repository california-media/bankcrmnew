import { useEffect, useState } from 'react';
import { Alert, Button, Tag, message } from 'antd';
import { CheckCircleOutlined } from '@ant-design/icons';
import api from '../api/client';
import { connectResult } from '../utils/uaePassMessages';

/**
 * Connect UAE PASS to the signed-in account, to sign in with it next time. `result`: the
 * ?uaepass= the server sends the browser back with.
 */
export default function UaePassConnect({ connected, result }) {
  const [opening, setOpening] = useState(false);
  const shown = connectResult(result);

  // Back from the UAE PASS page with the browser's own Back button: the page can be as it was left.
  useEffect(() => {
    const reset = () => setOpening(false);
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);

  const connect = async () => {
    setOpening(true);
    try {
      const { data } = await api.get('/auth/uaepass/link-url');
      window.location.assign(data.url);
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not open UAE PASS. Please try again.');
      setOpening(false);
    }
  };

  return (
    <div style={{ padding: '16px 20px' }}>
      {shown && <Alert type={shown.type} showIcon title={shown.text} style={{ marginBottom: 14, borderRadius: 8 }} />}
      {connected ? (
        <>
          <Tag color="green" icon={<CheckCircleOutlined />}>Connected</Tag>
          <div style={{ fontSize: 13, color: '#475569', marginTop: 8 }}>
            On the login page you can use &quot;Sign in with UAE PASS&quot;. Your email and password also keep working.
          </div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 13, color: '#475569', lineHeight: 1.6, marginBottom: 14 }}>
            Connect UAE PASS once, then sign in with it instead of email and password.
            Your name, mobile number, Emirates ID and nationality are then taken from UAE PASS. Your email and password also keep working.
          </div>
          <Button
            onClick={connect}
            loading={opening}
            icon={<img src="/uae-logo.png" alt="" style={{ height: 22, width: 'auto', display: 'block' }} />}
            style={{ height: 44, maxWidth: '100%', borderRadius: 999, borderColor: '#000', color: '#0B0F1E', fontWeight: 600, padding: '0 24px' }}
          >
            Connect UAE PASS
          </Button>
        </>
      )}
    </div>
  );
}
