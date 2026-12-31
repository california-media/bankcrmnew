import { useEffect, useState } from 'react';
import { Card, Checkbox, Form, Input, Button, Typography, Alert, Spin } from 'antd';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import api from '../api/client';
import { setPassword, clearError } from '../store/slices/authSlice';
import { validateUAEPhone } from '../utils/validatePhone';

function SetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const { status, error } = useSelector((s) => s.auth);

  const [verifying, setVerifying] = useState(true);
  const [invite, setInvite] = useState(null);
  const [verifyError, setVerifyError] = useState(null);
  // An agent created by a small agency: the account is there with a name and a mobile number.
  const isAgent = invite?.role === 'agent';

  useEffect(() => {
    if (!token) { setVerifying(false); setVerifyError('Missing token'); return; }
    api
      .get(`/auth/invite/${token}`)
      .then((res) => setInvite(res.data))
      .catch((err) => setVerifyError(err.response?.data?.message || 'Invalid invite'))
      .finally(() => setVerifying(false));
  }, [token]);

  useEffect(() => () => dispatch(clearError()), [dispatch]);

  // Only after this form: a link opened where somebody else is signed in still shows whose password it sets.
  const onFinish = async ({ name, phone, password }) => {
    const done = await dispatch(setPassword({ token, name, phone, password }));
    if (setPassword.fulfilled.match(done)) navigate(`/${done.payload.role}`, { replace: true });
  };

  if (verifying) {
    return <div style={{ display: 'flex', justifyContent: 'center', padding: 80 }}><Spin size="large" /></div>;
  }

  return (
    <div style={{ minHeight: '100vh', boxSizing: 'border-box', display: 'flex', justifyContent: 'center', alignItems: 'center', background: '#f0f2f5', padding: 16 }}>
      <Card style={{ width: 440, maxWidth: '100%' }}>
        <Typography.Title level={3} style={{ textAlign: 'center', marginBottom: 4 }}>{isAgent ? 'Set your password' : 'Activate Account'}</Typography.Title>
        {invite && (
          <Typography.Paragraph style={{ textAlign: 'center', color: '#888' }}>
            {isAgent ? <>Your MySilah account: <b>{invite.email}</b></> : <>Setting up <b>{invite.email}</b> ({invite.role})</>}
          </Typography.Paragraph>
        )}
        {(verifyError || error) && <Alert type="error" message={verifyError || error} style={{ marginBottom: 16 }} />}
        {invite && (
          <Form layout="vertical" onFinish={onFinish} initialValues={{ name: invite.name, phone: invite.phone }}>
            <Form.Item name="name" label={isAgent ? 'Full name' : 'Full name / Agency name'} rules={[{ required: true, whitespace: isAgent }]}>
              <Input />
            </Form.Item>
            <Form.Item name="phone" label={isAgent ? 'Mobile number' : 'Phone'} rules={isAgent ? [{ required: true, message: 'Mobile number is required' }, { validator: validateUAEPhone }] : []}>
              <Input />
            </Form.Item>
            <Form.Item name="password" label="Password" rules={[{ required: true, min: 6 }]}>
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            {isAgent && (
              <Form.Item
                name="agreeToTerms" valuePropName="checked"
                rules={[{ validator: (_, v) => (v ? Promise.resolve() : Promise.reject(new Error('You must accept the Terms and Conditions'))) }]}
              >
                <Checkbox>
                  I agree to the <a href="https://mysilah.ae/terms.html" target="_blank" rel="noreferrer">Terms and Conditions</a>
                </Checkbox>
              </Form.Item>
            )}
            <Button type="primary" htmlType="submit" loading={status === 'loading'} block>
              {isAgent ? 'Save and log in' : <>Activate &amp; Login</>}
            </Button>
          </Form>
        )}
      </Card>
    </div>
  );
}

export default SetPassword;
