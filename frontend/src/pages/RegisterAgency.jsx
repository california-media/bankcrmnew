import { useEffect, useState } from 'react';
import { Card, Form, Input, Button, Typography, Alert, Checkbox, Result, Select, Segmented, Grid } from 'antd';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { registerAgency, clearError, sendOtp, verifyOtp, resetOtp, setOtpError } from '../store/slices/authSlice';
import { validateUAELocalPhone, toFullUAEPhone } from '../utils/validatePhone';

const API_BASE = import.meta.env.VITE_API_URL?.replace(/\/api$/, '');

// The three accounts this page registers, by their ?type= (all wait for admin approval).
const KINDS = {
  agency: {
    accountType: 'agency',
    choice: 'Agency',
    title: 'Agency Registration',
    note: 'Admin will review and approve your registration.',
  },
  small: {
    accountType: 'small_agency',
    choice: 'Small Agency',
    title: 'Small Agency Registration',
    note: 'For a company that brings leads, with its own agents. MySilah checks and approves your registration first.',
  },
  super: {
    accountType: 'super_agent',
    choice: 'Super Referral Partner',
    title: 'Super Referral Partner Registration',
    note: 'Admin will review and approve your registration.',
  },
};

const SUBMITTED_TEXT = {
  agency: "Your agency registration is pending admin approval. You'll be able to login once approved.",
  small_agency: "Your Small Agency registration is sent. MySilah checks and approves it first. You'll be able to login once approved.",
  super_agent: "Your Super Referral Partner registration is pending admin approval. You'll be able to login once approved.",
};

// The form fields a UAE PASS sign-up fills in (Register hands the signed prefill over).
const prefillFields = (prefill) => {
  try {
    const { name, email, phone } = JSON.parse(atob(prefill.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return { name, email, phone: String(phone || '').replace(/\D/g, '').replace(/^(00971|971|0)/, '') };
  } catch {
    return {};
  }
};

function RegisterAgency() {
  const dispatch = useDispatch();
  const { status, error, otpStatus, otpError, phoneVerifyToken } = useSelector((s) => s.auth);
  const [form] = Form.useForm();
  const screens = Grid.useBreakpoint();
  const isPhone = !screens.sm;
  const [submitted, setSubmitted] = useState(null); // null | the account type that was registered
  const [searchParams] = useSearchParams();
  const [kind, setKind] = useState(KINDS[searchParams.get('type')] ? searchParams.get('type') : 'agency');
  const isSmall = kind === 'small';
  // Back from UAE PASS: the signed prefill, or why it failed (small agency sign-up only).
  const { uaepassPrefill, uaepassError } = useLocation().state || {};
  const [prefilled] = useState(() => (uaepassPrefill ? prefillFields(uaepassPrefill) : {}));
  const [otpDigits, setOtpDigits] = useState(['', '', '', '', '', '']);
  const [resendTimer, setResendTimer] = useState(60);
  const [canResend, setCanResend] = useState(false);

  useEffect(() => {
    if (otpStatus !== 'sent' && otpStatus !== 'verifying') return;
    if (resendTimer <= 0) { setCanResend(true); return; }
    const interval = setInterval(() => setResendTimer((t) => t - 1), 1000);
    return () => clearInterval(interval);
  }, [otpStatus, resendTimer]);

  // Start clean (OTP state is shared with the agent registration page) and clean up on leave
  useEffect(() => {
    dispatch(resetOtp());
    return () => { dispatch(resetOtp()); dispatch(clearError()); };
  }, [dispatch]);

  const startOtp = () => {
    const phone = toFullUAEPhone(form.getFieldValue('phone'));
    setOtpDigits(['', '', '', '', '', '']);
    setResendTimer(60);
    setCanResend(false);
    dispatch(sendOtp({ phone }));
  };

  const handleSendOtp = async () => {
    try { await form.validateFields(['phone']); } catch { return; }
    startOtp();
  };

  const handleChangeNumber = () => {
    dispatch(resetOtp());
    setOtpDigits(['', '', '', '', '', '']);
    setResendTimer(60);
    setCanResend(false);
  };

  const handleOtpDigitChange = (index, value) => {
    const clean = value.replace(/\D/g, '').slice(-1);
    const next = [...otpDigits];
    next[index] = clean;
    setOtpDigits(next);
    if (clean && index < 5) document.getElementById(`agency-otp-digit-${index + 1}`)?.focus();
  };

  const handleVerifyOtp = () => {
    dispatch(verifyOtp({ phone: toFullUAEPhone(form.getFieldValue('phone')), otp: otpDigits.join('') }));
  };

  const onFinish = async (values) => {
    if (otpStatus !== 'verified') {
      dispatch(setOtpError('Please verify your phone number before submitting'));
      return;
    }
    const result = await dispatch(registerAgency({
      name:         values.name,
      accountType:  KINDS[kind].accountType,
      ...(kind === 'super' ? {} : { companyName: values.companyName, tradeLicense: values.tradeLicense }),
      ...(isSmall && uaepassPrefill ? { uaepassPrefill } : {}),
      email:        values.email,
      phone:        values.phone ? toFullUAEPhone(values.phone) : undefined,
      password:     values.password,
      emiratesId:   values.emiratesId,
      city:         values.city,
      phoneVerifyToken,
    }));
    if (!result.error) setSubmitted(result.payload?.accountType || 'agency');
  };

  // UAE PASS answers on /register; the flag brings a failed sign-up back to this page.
  const handleUaePass = () => {
    try { sessionStorage.setItem('signupAccount', 'small_agency'); } catch { /* only the way back is lost */ }
    window.location.href = `${API_BASE}/api/auth/uaepass/init?account=small_agency`;
  };

  if (submitted) {
    return (
      <div style={{ minHeight: '100vh', boxSizing: 'border-box', display: 'flex', justifyContent: 'center', alignItems: 'center', background: '#f0f2f5', padding: '16px' }}>
        <Card style={{ width: 480, maxWidth: '100%', textAlign: 'center' }}>
          <Result
            status="success"
            title="Registration Submitted!"
            subTitle={SUBMITTED_TEXT[submitted] || SUBMITTED_TEXT.agency}
            extra={<Link to="/login"><Button type="primary">Go to Login</Button></Link>}
          />
        </Card>
      </div>
    );
  }

  const itemStyle = { marginBottom: 10 };

  return (
    <div style={{ minHeight: '100vh', boxSizing: 'border-box', display: 'flex', justifyContent: 'center', alignItems: 'center', background: '#f0f2f5', padding: '16px' }}>
      <Card style={{ width: 460, maxWidth: '100%' }} styles={{ body: { padding: '20px 24px' } }}>
        <div style={{ textAlign: 'center', marginBottom: 16 }}>
          <img src="/mysilah.svg" alt="Inizio Global" style={{ height: 40, width: 'auto', objectFit: 'contain' }} />
        </div>
        <Typography.Title level={4} style={{ textAlign: 'center', marginBottom: 10, fontWeight: 600 }}>
          {KINDS[kind].title}
        </Typography.Title>
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}>
          <Segmented
            block={isPhone}
            orientation={isPhone ? 'vertical' : 'horizontal'}
            value={kind}
            onChange={setKind}
            options={Object.entries(KINDS).map(([value, k]) => ({ label: k.choice, value }))}
          />
        </div>
        <Typography.Paragraph style={{ textAlign: 'center', color: '#888', marginBottom: 16, fontSize: 13 }}>
          {KINDS[kind].note}
        </Typography.Paragraph>

        {error && <Alert type="error" message={error} style={{ marginBottom: 10 }} onClose={() => dispatch(clearError())} closable />}
        {isSmall && uaepassError && <Alert type="error" message={uaepassError} style={{ marginBottom: 10 }} closable />}
        {isSmall && uaepassPrefill && <Alert type="success" showIcon message="UAE PASS verified. Complete your registration below." style={{ marginBottom: 10 }} />}

        <Form form={form} layout="vertical" onFinish={onFinish} initialValues={prefilled}>
          <Form.Item name="name" rules={[{ required: true, message: 'Full name required' }]} style={itemStyle}>
            <Input placeholder="Full Name *" />
          </Form.Item>
          <Form.Item name="phone" rules={[{ required: true, message: 'Phone required' }, { validator: validateUAELocalPhone }]} style={itemStyle}>
            <Input
              addonBefore={<span style={{ userSelect: 'none', pointerEvents: 'none', cursor: 'default' }}>🇦🇪 +971</span>}
              placeholder="501234567"
              disabled={otpStatus === 'verified'}
              suffix={
                otpStatus === 'verified' ? (
                  <span style={{ color: '#16A34A', fontSize: 12, fontWeight: 600 }}>Verified ✓</span>
                ) : (otpStatus === 'idle' || otpStatus === 'sending') ? (
                  <Button type="link" onClick={handleSendOtp} loading={otpStatus === 'sending'} style={{ padding: 0, fontSize: 12, fontWeight: 600, color: '#7C3AED' }}>
                    <img src="/whatsapp-icon.png" width={20} alt="" /> Send OTP
                  </Button>
                ) : null
              }
            />
          </Form.Item>
          {otpError && <Alert type="error" message={otpError} style={{ marginBottom: 8 }} />}
          {(otpStatus === 'sent' || otpStatus === 'verifying') && (
            <div style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                {otpDigits.map((digit, i) => (
                  <Input
                    key={i}
                    id={`agency-otp-digit-${i}`}
                    value={digit}
                    onChange={(e) => handleOtpDigitChange(i, e.target.value)}
                    maxLength={1}
                    style={{ width: 38, textAlign: 'center' }}
                  />
                ))}
                <Button type="primary" onClick={handleVerifyOtp} loading={otpStatus === 'verifying'} disabled={otpDigits.some((d) => !d) || otpStatus === 'sending'}>
                  Verify
                </Button>
              </div>
              <div style={{ fontSize: 12, color: '#6B7186', display: 'flex', gap: 12, alignItems: 'center' }}>
                {canResend ? (
                  <Button type="link" size="small" onClick={startOtp} style={{ padding: 0 }}>Resend OTP</Button>
                ) : (
                  `Resend OTP in ${resendTimer}s`
                )}
                <Button type="link" size="small" onClick={handleChangeNumber} style={{ padding: 0 }}>Change number</Button>
              </div>
            </div>
          )}
          <Form.Item name="email" rules={[{ required: true, type: 'email', message: 'Valid email required' }]} style={itemStyle}>
            <Input placeholder="Email *" />
          </Form.Item>
          {kind !== 'super' && (
            <>
              <Form.Item name="companyName" rules={[{ required: true, message: 'Company name required' }]} style={itemStyle}>
                <Input placeholder="Company Name *" />
              </Form.Item>
              <Form.Item name="tradeLicense" style={itemStyle}>
                <Input placeholder="Trade License Number (optional, e.g. CN-123456)" />
              </Form.Item>
            </>
          )}
          {!isSmall && (
            <Form.Item name="emiratesId" style={itemStyle}>
              <Input placeholder="Emirates ID — 784-XXXX-XXXXXXX-X" />
            </Form.Item>
          )}
          <Form.Item name="city" rules={[{ required: true, message: 'City required' }]} style={itemStyle}>
            <Select showSearch optionFilterProp="children" placeholder="City *">
              <Select.Option value="Abu Dhabi">Abu Dhabi</Select.Option>
              <Select.Option value="Dubai">Dubai</Select.Option>
              <Select.Option value="Sharjah">Sharjah</Select.Option>
              <Select.Option value="Ajman">Ajman</Select.Option>
              <Select.Option value="Umm Al Quwain">Umm Al Quwain</Select.Option>
              <Select.Option value="Ras Al Khaimah">Ras Al Khaimah</Select.Option>
              <Select.Option value="Fujairah">Fujairah</Select.Option>
            </Select>
          </Form.Item>
          <Form.Item name="password" rules={[{ required: true, min: 6, message: 'Min 6 characters' }]} style={itemStyle}>
            <Input.Password placeholder="Password *" />
          </Form.Item>
          <Form.Item
            name="agreeToTerms" valuePropName="checked" style={itemStyle}
            rules={[{ validator: (_, v) => v ? Promise.resolve() : Promise.reject('You must accept the Terms and Conditions') }]}
          >
            <Checkbox>I agree to the <a href="https://mysilah.ae/terms.html" target="_blank" rel="noreferrer">Terms and Conditions</a></Checkbox>
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={status === 'loading'} block>
            Submit for Approval
          </Button>
          {isSmall && !uaepassPrefill && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '10px 0 8px' }}>
                <div style={{ flex: 1, height: 1, background: '#E8E8EE' }} />
                <span style={{ fontSize: 12, color: '#9AA0B4', whiteSpace: 'nowrap' }}>or sign up with UAE PASS</span>
                <div style={{ flex: 1, height: 1, background: '#E8E8EE' }} />
              </div>
              <Button
                block shape="round" onClick={handleUaePass}
                icon={<img src="/uae-logo.png" alt="" style={{ height: 26, width: 'auto', objectFit: 'contain' }} />}
                style={{ height: 44, fontSize: 17, fontWeight: 600, color: '#0B0F1E', borderColor: '#000' }}
              >
                Sign up with UAE PASS
              </Button>
            </>
          )}
        </Form>

        <Typography.Paragraph style={{ textAlign: 'center', marginTop: 12, marginBottom: 0, fontSize: 13 }}>
          Already have an account? <Link to="/login">Login</Link>
          <div style={{ display:'flex', alignItems:'center', gap:10, margin:'8px 0' }}>
            <span style={{ flex:1, height:1, background:'#E5E7EB' }} />
            <span style={{ fontSize:12, color:'#9AA0B4' }}>or</span>
            <span style={{ flex:1, height:1, background:'#E5E7EB' }} />
          </div>
          <Link to="/register">Register as Referral Partner</Link>
        </Typography.Paragraph>
      </Card>
    </div>
  );
}

export default RegisterAgency;
