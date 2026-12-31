import { useEffect, useState } from 'react';
import { Form, Input, Button, Alert, Checkbox, Grid } from 'antd';
import { MailOutlined } from '@ant-design/icons';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { registerAgent, clearError, sendOtp, verifyOtp, resetOtp, resetRegistrationPending, setOtpError } from '../store/slices/authSlice';
import { validateUAELocalPhone, toFullUAEPhone } from '../utils/validatePhone';
import { ACCOUNT_ERRORS } from '../utils/uaePassMessages';

const API_BASE = import.meta.env.VITE_API_URL?.replace(/\/api$/, '') ;

const UAE_PASS_ERROR_MESSAGES = {
  invalid_state:    'Something went wrong during the login, please try again later!1',
  token_failed:     'Something went wrong during the login, please try again later!2',
  userinfo_failed:  'Something went wrong during the login, please try again later!3',
  server_error:     'Something went wrong during the login, please try again later!4',
  invalid_request:  'User cancelled the login.',
  login_required:   'User cancelled the login.',
  access_denied:    'User cancelled the login.',
  cancelledOnApp:   'User cancelled the login.',
  cancelledOnWeb:   'User cancelled the login.',
  cancelledOnMobile:'User cancelled the login.',
  account_deactivated: 'Your account has been deactivated. Kindly contact support for activation on support@mysilah.ae',
  account_not_active: 'Your account is not active yet. Please complete verification or wait for admin approval.',
  ...ACCOUNT_ERRORS,
  unverified_user:  'You are not eligible to access this service. Your account is either not upgraded or you have a visitor account. Please contact MySilah to access the services.',
};

const inputStyle = { borderRadius: 10, fontSize: 13, borderColor: '#E8E8EE', height: 38 };
const itemStyle  = { marginBottom: 7 };
const { useBreakpoint } = Grid;

function Register() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // Partner code from the referral link (?ref=), kept for the tab so the UAE PASS round trip doesn't lose it.
  const [refCode] = useState(() => {
    const fromUrl = (searchParams.get('ref') || '').trim().toUpperCase();
    try {
      if (fromUrl) sessionStorage.setItem('signupRef', fromUrl);
      return fromUrl || sessionStorage.getItem('signupRef') || '';
    } catch {
      return fromUrl;
    }
  });
  const { user, status, error, registrationPending, otpStatus, otpError, phoneVerifyToken } = useSelector((s) => s.auth);
  const [form] = Form.useForm();
  const screens = useBreakpoint();
  const isPhone = !screens.sm;
  const [uaepassError, setUaepassError] = useState(null);
  const [otpDigits, setOtpDigits] = useState(['', '', '', '', '', '']);
  const [resendTimer, setResendTimer] = useState(60);
  const [canResend, setCanResend] = useState(false);

  useEffect(() => {
    if (user) navigate(`/${user.role}`, { replace: true });
  }, [user, navigate]);

  useEffect(() => () => dispatch(clearError()), [dispatch]);

  useEffect(() => {
    if (otpStatus !== 'sent' && otpStatus !== 'verifying') return;
    if (resendTimer <= 0) { setCanResend(true); return; }
    const interval = setInterval(() => setResendTimer((t) => t - 1), 1000);
    return () => clearInterval(interval);
  }, [otpStatus, resendTimer]);

  useEffect(() => () => dispatch(resetOtp()), [dispatch]);

  useEffect(() => () => dispatch(resetRegistrationPending()), [dispatch]);

  useEffect(() => {
    const prefill = searchParams.get('uaepass_prefill');
    const toSmallAgency = (state) => navigate('/register/agency?type=small', { replace: true, state });
    // UAE PASS always answers here. Was it a small agency's sign-up (RegisterAgency)?
    let wasSmallAgency = false;
    try {
      wasSmallAgency = sessionStorage.getItem('signupAccount') === 'small_agency';
      sessionStorage.removeItem('signupAccount');
    } catch { /* storage is off: stay on this page */ }
    if (prefill) {
      try {
        const payload = JSON.parse(atob(prefill.split('.')[1]));
        if (payload.account === 'small_agency') {
          toSmallAgency({ uaepassPrefill: prefill });
          return;
        }
        form.setFieldsValue({
          name:            payload.name       || '',
          phone:           payload.phone      || '',
          emiratesId:      payload.emiratesId || '',
          _uaepassPrefill: prefill,
        });
      } catch { /* ignore */ }
    }
    const errCode = searchParams.get('uaepass_error');
    if (errCode) {
      const text = UAE_PASS_ERROR_MESSAGES[errCode] || 'User cancelled the login';
      if (wasSmallAgency) toSmallAgency({ uaepassError: text });
      else setUaepassError(text);
    }
  }, [searchParams]);

  const onFinish = (values) => {
    if (otpStatus !== 'verified') {
      dispatch(setOtpError('Please verify your phone number before creating an account'));
      return;
    }
    const payload = {
      name:       values.name,
      email:      values.email,
      password:   values.password,
      phone:      values.phone ? toFullUAEPhone(values.phone) : undefined,
      emiratesId: values.emiratesId,
      referralCode:   values.referralCode?.trim() || undefined,
      superAgentCode: values.superAgentCode?.trim() || undefined,
      phoneVerifyToken,
    };
    // The signed UAE PASS prefill token: the server takes the UAE PASS id and UUID from it (never a raw id).
    if (values._uaepassPrefill) payload.uaepassPrefill = values._uaepassPrefill;
    dispatch(registerAgent(payload));
  };

  const handleSendOtp = async () => {
    try {
      await form.validateFields(['phone']);
    } catch {
      return;
    }
    const phone = toFullUAEPhone(form.getFieldValue('phone'));
    setOtpDigits(['', '', '', '', '', '']);
    setResendTimer(60);
    setCanResend(false);
    dispatch(sendOtp({ phone }));
  };

  const handleChangeNumber = () => {
    dispatch(resetOtp());
    setOtpDigits(['', '', '', '', '', '']);
    setResendTimer(60);
    setCanResend(false);
  };

  const handleResendOtp = () => {
    const phone = toFullUAEPhone(form.getFieldValue('phone'));
    setOtpDigits(['', '', '', '', '', '']);
    setResendTimer(60);
    setCanResend(false);
    dispatch(sendOtp({ phone }));
  };

  const handleOtpDigitChange = (index, value) => {
    const clean = value.replace(/\D/g, '').slice(-1);
    const next = [...otpDigits];
    next[index] = clean;
    setOtpDigits(next);
    if (clean && index < 5) {
      const nextInput = document.getElementById(`otp-digit-${index + 1}`);
      if (nextInput) nextInput.focus();
    }
  };

  const handleVerifyOtp = () => {
    const phone = toFullUAEPhone(form.getFieldValue('phone'));
    const otp = otpDigits.join('');
    dispatch(verifyOtp({ phone, otp }));
  };

  // The partner code goes along (?ref=), so an account UAE PASS creates straight away keeps the invite.
  const handleUaePass = () => {
    const ref = refCode ? `?ref=${encodeURIComponent(refCode)}` : '';
    window.location.href = `${API_BASE}/api/auth/uaepass/init${ref}`;
  };
  const isPrefilled   = !!searchParams.get('uaepass_prefill');

  if (registrationPending) {
    return (
      <div className="register-root">
        <div style={{ position:'absolute', top:-160, left:-160, width:480, height:480, borderRadius:'50%', pointerEvents:'none', background:'radial-gradient(circle, rgba(124,58,237,0.10) 0%, transparent 60%)' }} />
        <div style={{ position:'absolute', bottom:-160, right:-100, width:400, height:400, borderRadius:'50%', pointerEvents:'none', background:'radial-gradient(circle, rgba(14,165,233,0.09) 0%, transparent 60%)' }} />

        <div className="register-card" style={{
          background: '#fff',
          border: '1.5px solid #7C3AED',
          borderRadius: 16,
          padding:'48px 40px', textAlign:'center',
          boxShadow:'0 24px 64px -16px rgba(11,15,30,0.10), 0 8px 24px -8px rgba(11,15,30,0.06)',
        }}>
          <div style={{ width:64, height:64, borderRadius:'50%', background:'linear-gradient(135deg,rgba(124,58,237,0.10),rgba(14,165,233,0.08))', display:'flex', alignItems:'center', justifyContent:'center', margin:'0 auto 20px' }}>
            <MailOutlined style={{ fontSize:28, color:'#7C3AED' }} />
          </div>
          <h2 style={{ fontSize:22, fontWeight:700, color:'#0B0F1E', margin:'0 0 8px', letterSpacing:'-0.025em' }}>Check your email</h2>
          <p style={{ fontSize:14, color:'#6B7186', lineHeight:1.65, margin:'0 0 20px' }}>
            We sent a verification link to your email. Click it to activate your account.
          </p>
          <p style={{ fontSize:12, color:'#9AA0B4', margin:0 }}>
            Didn't receive it? Check spam or{' '}
            <Link to="/login" style={{ color:'#7C3AED', fontWeight:500 }}>return to login</Link>.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="register-root">

      {/* Orb top-left */}
      <div style={{ position:'absolute', top:-160, left:-160, width:480, height:480, borderRadius:'50%', pointerEvents:'none', background:'radial-gradient(circle, rgba(124,58,237,0.10) 0%, transparent 60%)' }} />
      {/* Orb bottom-right */}
      <div style={{ position:'absolute', bottom:-160, right:-100, width:400, height:400, borderRadius:'50%', pointerEvents:'none', background:'radial-gradient(circle, rgba(14,165,233,0.09) 0%, transparent 60%)' }} />

      <div className="register-card" style={{
        background: '#fff',
        border: '1px solid #E8E8EE',
        borderTop: '3px solid #7C3AED',
        borderRadius: 16,
        padding: isPhone ? '20px 20px 16px' : '20px 32px 16px',
        boxShadow:'0 24px 64px -16px rgba(11,15,30,0.10), 0 8px 24px -8px rgba(11,15,30,0.06)',
        position: 'relative',
        zIndex: 1,
      }}>

        {/* Logo inside card */}
        <div style={{ textAlign:'center', marginBottom:10 }}>
          <img src="/mysilah.svg" alt="MySilah" style={{ height:32, width:'auto', objectFit:'contain' }} />
        </div>

        {/* Heading */}
        <h2 style={{ fontSize:20, fontWeight:700, color:'#0B0F1E', textAlign:'center', margin:'0 0 2px', letterSpacing:'-0.025em' }}>
          Referral Partner Registration
        </h2>
        <p style={{ fontSize:13, color:'#6B7186', textAlign:'center', margin:'0 0 12px' }}>
          Sign up to submit leads and earn incentives
        </p>

        {uaepassError && <Alert type="error" message={uaepassError} style={{ marginBottom:12, borderRadius:10 }} closable onClose={() => setUaepassError(null)} />}
        {error        && <Alert type="error" message={error}        style={{ marginBottom:12, borderRadius:10 }} />}
        {isPrefilled  && <Alert type="success" message="UAE Pass verified — complete your registration below" style={{ marginBottom:12, borderRadius:10 }} showIcon />}

        <Form form={form} layout="vertical" onFinish={onFinish} requiredMark={false}>
          <Form.Item name="_uaepassPrefill" hidden><Input /></Form.Item>

          <Form.Item name="name"  rules={[{ required:true, message:'Name required' }]}            style={itemStyle}>
            <Input placeholder="Full Name * (as per Emirates Id)" style={inputStyle} />
          </Form.Item>
          <Form.Item name="email" rules={[{ required:true, type:'email', message:'Valid email required' }]} style={itemStyle}>
            <Input placeholder="Email *" style={inputStyle} />
          </Form.Item>
          <Form.Item
            name="phone"
            rules={[{ required: true, message: 'Phone number is required' }, { validator: validateUAELocalPhone }]}
            style={itemStyle}
          >
            <Input
              addonBefore={<span style={{ userSelect: 'none', pointerEvents: 'none', cursor: 'default' }}>🇦🇪 +971</span>}
              placeholder="501234567"
              style={inputStyle}
              disabled={otpStatus === 'verified'}
              suffix={
                otpStatus === 'verified' ? (
                  <span style={{ color: '#16A34A', fontSize: 12, fontWeight: 600 }}>Verified ✓</span>
                ) : (otpStatus === 'idle' || otpStatus === 'sending') ? (
                  <Button
                    type="link"
                    // size="small"
                    
                    onClick={handleSendOtp}
                    loading={otpStatus === 'sending'}
                    style={{ padding: 0, fontSize: 12, fontWeight: 600, color: '#7C3AED' }}
                  >
                   <img src ="whatsapp-icon.png" width={20}/> Send OTP
                  </Button>
                ) : null
              }
            />
          </Form.Item>

          {otpError && <Alert type="error" message={otpError} style={{ marginBottom: 8, borderRadius: 10 }} />}

          {(otpStatus === 'sent' || otpStatus === 'verifying') && (
            <div style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                {otpDigits.map((digit, i) => (
                  <Input
                    key={i}
                    id={`otp-digit-${i}`}
                    value={digit}
                    onChange={(e) => handleOtpDigitChange(i, e.target.value)}
                    maxLength={1}
                    style={{ width: 38, textAlign: 'center', ...inputStyle }}
                  />
                ))}
                <Button
                  type="primary"
                  onClick={handleVerifyOtp}
                  loading={otpStatus === 'verifying'}
                  disabled={otpDigits.some((d) => !d) || otpStatus === 'sending'}
                >
                  Verify
                </Button>
              </div>
              <div style={{ fontSize: 12, color: '#6B7186', display: 'flex', gap: 12, alignItems: 'center' }}>
                {canResend ? (
                  <Button type="link" size="small" onClick={handleResendOtp} style={{ padding: 0 }}>
                    Resend OTP
                  </Button>
                ) : (
                  `Resend OTP in ${resendTimer}s`
                )}
                <Button type="link" size="small" onClick={handleChangeNumber} style={{ padding: 0 }}>
                  Change number
                </Button>
              </div>
            </div>
          )}
          <Form.Item name="password" rules={[{ required:true, min:6, message:'Min 6 characters' }]} style={itemStyle}>
            <Input.Password placeholder="Password *" style={inputStyle} />
          </Form.Item>
          <Form.Item name="emiratesId" rules={[{ required: true, message: 'Emirates ID is required' }]} style={itemStyle}>
            <Input placeholder="Emirates ID * — 784-XXXX-XXXXXXX-X" style={inputStyle} />
          </Form.Item>
          <Form.Item name="referralCode" style={itemStyle} initialValue={refCode || undefined}>
            <Input prefix={<span style={{ color:'#94a3b8', marginRight:4 }}>Partner Code</span>} placeholder="(optional)" style={inputStyle} />
          </Form.Item>
          <Form.Item name="superAgentCode" style={itemStyle} initialValue={(searchParams.get('sa') || '').toUpperCase() || undefined}>
            <Input placeholder="Super Referral Partner or Small Agency Code (optional)" style={inputStyle} />
          </Form.Item>

          <Form.Item
            name="agreeToTerms" valuePropName="checked" style={{ marginBottom:10, marginTop:2 }}
            rules={[{ validator:(_, v) => v ? Promise.resolve() : Promise.reject('You must accept the Terms and Conditions') }]}
          >
            <Checkbox style={{ fontSize:13, color:'#374151' }}>
              I agree to the{' '}
              <a href="https://mysilah.ae/terms.html" target="_blank" rel="noreferrer" style={{ color:'#7C3AED', fontWeight:500 }}>Terms and Conditions</a>
            </Checkbox>
          </Form.Item>

          <Button
            type="primary" htmlType="submit" loading={status === 'loading'}
            block size="large"
            style={{
              borderRadius:999, height:48, fontSize:15, fontWeight:600,
              background:'linear-gradient(90deg,#7C3AED,#8B5CF6 50%,#0EA5E9)',
              border:'none', boxShadow:'0 4px 18px rgba(124,58,237,0.38)',
              letterSpacing:'-0.01em',
            }}
          >
            {isPrefilled ? 'Complete Registration' : 'Create account →'}
          </Button>

          {!isPrefilled && (
            <>
              {/* Divider */}
              <div style={{ display:'flex', alignItems:'center', gap:10, margin:'10px 0 8px' }}>
                <div style={{ flex:1, height:1, background:'#E8E8EE' }} />
                <span style={{ fontSize:12, color:'#9AA0B4', whiteSpace:'nowrap' }}>or sign up with UAE PASS</span>
                <div style={{ flex:1, height:1, background:'#E8E8EE' }} />
              </div>

              {/* UAE PASS button */}
              <style>{`
                .uaepass-btn {
                  width: 100%; min-width: 300px; min-height: 44px; height: 44px;
                  margin: 5px 0;
                  display: flex; align-items: center; justify-content: center; gap: 5px;
                  padding: 10px 30px;
                  background: #fff; border: 1.5px solid #E8E8EE; border-radius: 999px;
                  cursor: pointer; font-size: 19px; font-weight: 600; color: #0B0F1E;
                  box-shadow: 0 1px 4px rgba(11,15,30,0.05);
                  transition: border-color 0.18s, box-shadow 0.18s, background-color 0.18s;
                  border-color:black;
                }
                .uaepass-btn:hover:not(:disabled) {
                  border-color: #059669;
                  box-shadow: 0 0 0 3px rgba(5,150,105,0.12);
                }
                .uaepass-btn:focus-visible {
                  outline: none;
                  border-color: #059669;
                  box-shadow: 0 0 0 3px rgba(5,150,105,0.18);
                }
                .uaepass-btn:active:not(:disabled) {
                  background: #F3F4F6;
                  border-color: #D1D5DB;
                }
                .uaepass-btn:disabled {
                  opacity: 0.5;
                  cursor: not-allowed;
                  box-shadow: none;
                }
                @media (max-width: 575px) {
                  .uaepass-btn { min-width: 0; padding: 10px 12px; }
                }
              `}</style>
              <div style={{ display:'flex', justifyContent:'center', }}>
              <button
                type="button" onClick={handleUaePass}
                className="uaepass-btn"
                style={{marginTop:2}}
              >
                <img
                  src="/uae-logo.png"
                  alt="UAE PASS" style={{ height:28, width:'auto', objectFit:'contain' }}
                />
                Sign up with UAE PASS
              </button>
              </div>
              <div style={{ display:'flex', justifyContent:'center', marginTop:5 }}>
                <p style={{ textAlign:'center', fontSize:15, color:'#78849E', margin: isPhone ? '2px 0 0' : '2px 0 0 50px', minWidth: isPhone ? 0 : 300, textAlign:'center', fontFamily:"sf-pro-medium" }}>
                  {/* Instant verification using your Emirates ID */}
                  A single trusted digital identity for all citizens, residents, and visitors.
                </p>
              </div>
            </>
          )}
        </Form>

        <div style={{ textAlign:'center', marginTop:10, marginBottom:0, fontSize:12, color:'#9AA0B4', lineHeight:1.5 }}>
          Already have an account?{' '}
          <Link to="/login" style={{ color:'#7C3AED', fontWeight:500 }}>Login</Link>
          <div style={{ display:'flex', alignItems:'center', gap:10, margin:'8px 0' }}>
            <span style={{ flex:1, height:1, background:'#E5E7EB' }} />
            <span style={{ fontSize:12, color:'#9AA0B4' }}>or</span>
            <span style={{ flex:1, height:1, background:'#E5E7EB' }} />
          </div>
          <Link to="/register/agency" style={{ color:'#7C3AED', fontWeight:500 }}>Register as Agency</Link>
          {' · '}
          <Link to="/register/agency?type=small" style={{ color:'#7C3AED', fontWeight:500 }}>Register as Small Agency</Link>
          {' · '}
          <Link to="/register/agency?type=super" style={{ color:'#7C3AED', fontWeight:500 }}>Register as Super Referral Partner</Link>
        </div>
      </div>
    </div>
  );
}

export default Register;
