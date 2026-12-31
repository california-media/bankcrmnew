import { useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  Row, Col, Avatar, Tag, Form, Input, Button,
  Space, Divider, message, Tooltip, Modal, Alert, Dropdown, Upload, Checkbox, Select,
} from 'antd';
import {
  UserOutlined, MailOutlined, PhoneOutlined, CalendarOutlined,
  CopyOutlined, CheckOutlined, EditOutlined, SaveOutlined,
  CloseOutlined, BankOutlined, IdcardOutlined, LinkOutlined,
  DeleteOutlined, WarningOutlined, CameraOutlined, InfoCircleOutlined, UploadOutlined,
  FilePdfOutlined, FileImageOutlined, CheckCircleOutlined, CloseCircleOutlined, ClockCircleOutlined,
} from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { updateProfile, logout } from '../store/slices/authSlice';
import api from '../api/client';
import { PrivateFileLink } from '../components/PrivateFile';
import UaePassConnect from '../components/UaePassConnect';

const UPLOADS_BASE = import.meta.env.VITE_UPLOADS_BASE || (import.meta.env.VITE_API_URL || 'http://localhost:5000/api').replace(/\/api$/, '/uploads');

const ROLE_BG    = { admin: '#7c3aed', agency: '#1e40af', agent: '#7C3AED', employee: '#b45309' };
const ROLE_LIGHT = { admin: '#ede9fe', agency: '#dbeafe', agent: '#ede9fe', employee: '#fef3c7' };
const ROLE_TEXT  = { admin: '#7c3aed', agency: '#1e40af', agent: '#7C3AED', employee: '#b45309' };
const ROLE_LABELS = { admin: 'Admin', agency: 'Agency', agent: 'Agent', employee: 'Employee' };

const Section = ({ children, style }) => (
  <div style={{
    background: '#fff',
    borderRadius: 14,
    border: '1px solid #ede9fe',
    borderTop: '3px solid #7C3AED',
    boxShadow: '0 2px 12px rgba(124,58,237,0.07), 0 1px 3px rgba(124,58,237,0.04)',
    marginBottom: 20,
    overflow: 'hidden',
    ...style,
  }}>
    {children}
  </div>
);

const SectionHeader = ({ title, action }) => (
  <div style={{ padding: '14px 20px', borderBottom: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
    <span style={{ fontWeight: 700, fontSize: 14, color: '#0f172a' }}>{title}</span>
    {action}
  </div>
);

const InfoRow = ({ icon, label, value }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 20px', borderBottom: '1px solid #f8fafc', flexWrap: 'wrap' }}>
    <span style={{ color: '#94a3b8', fontSize: 15, width: 20, flexShrink: 0 }}>{icon}</span>
    <span style={{ fontSize: 12, color: '#94a3b8', width: 110, flexShrink: 0 }}>{label}</span>
    <span style={{ fontSize: 13, color: '#0f172a', fontWeight: 500, wordBreak: 'break-word' }}>{value || '—'}</span>
  </div>
);

// The partner an agent works under: a small agency is known by its company.
const isSmallPartner = (p) => p.isSmallAgency || p.partnerType === 'small_agency';
const partnerName = (p) => (isSmallPartner(p) && p.companyName) || p.name;

// What joining means. A small agency has its own amounts and knows its agents' reward, so it
// must not promise what a super agent can.
function JoinMessage({ partner, name }) {
  if (isSmallPartner(partner)) {
    return (
      <div style={{ fontSize: 13, lineHeight: 1.6 }}>
        <p style={{ margin: '0 0 8px' }}>
          You will work as an agent of <strong>{name}</strong>. It has its own amounts, so your reward per lead can be different.
        </p>
        <p style={{ margin: '0 0 8px' }}>They will see the leads you submit from now on, but not the customer's phone or email.</p>
        <p style={{ margin: 0, color: '#b45309' }}>This is permanent. You can't switch to another partner or leave later.</p>
      </div>
    );
  }
  return (
    <div style={{ fontSize: 13, lineHeight: 1.6 }}>
      <p style={{ margin: '0 0 8px' }}>
        <strong>{name}</strong> will be your super agent for every lead you submit from now on. Your own commission does not change.
      </p>
      <p style={{ margin: '0 0 8px' }}>They will see those leads, but not the customer's phone, email or your commission.</p>
      <p style={{ margin: 0, color: '#b45309' }}>This is permanent — you can't switch to another super agent or leave later.</p>
    </div>
  );
}

// Agent with no super agent or small agency (and not under an agency) can join one by code —
// one-time, so the agent sees its name and what changes, and confirms first.
function JoinSuperAgent({ onJoined }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const join = async () => {
    const clean = code.trim().toUpperCase();
    if (!clean) { message.error('Enter a code'); return; }
    setBusy(true);
    try {
      const { data: sa } = await api.get('/super-agent/lookup', { params: { code: clean } });
      const name = partnerName(sa);
      Modal.confirm({
        title: `Join ${name}?`,
        content: <JoinMessage partner={sa} name={name} />,
        okText: 'Join',
        onOk: async () => {
          try {
            const { data } = await api.post('/super-agent/join', { code: clean, partnerType: sa.partnerType });
            message.success(`You have joined ${name}`);
            onJoined(data.superAgent);
          } catch (err) {
            message.error(err.response?.data?.message || 'Failed to join');
          }
        },
      });
    } catch (err) {
      message.error(err.response?.data?.message || 'Invalid or inactive code');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ padding: '12px 20px', borderTop: '1px solid #f1f5f9' }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 4 }}>
        Join a Super Agent or Small Agency
      </div>
      <div style={{ fontSize: 12, color: '#64748b', marginBottom: 8 }}>Have a code from a super agent or small agency? Enter it to join them.</div>
      <Space.Compact style={{ width: '100%' }}>
        <Input
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          onPressEnter={join}
          placeholder="Code (e.g. SA1A2B3C)"
          maxLength={20}
          style={{ fontFamily: 'monospace' }}
        />
        <Button type="primary" loading={busy} onClick={join}>Join</Button>
      </Space.Compact>
    </div>
  );
}

export default function Profile() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const { user: authUser } = useSelector((s) => s.auth);

  const [searchParams, setSearchParams] = useSearchParams();
  // UAE PASS sends the browser back here with the result: kept for this visit, taken out of the address.
  const [uaePassResult]               = useState(() => searchParams.get('uaepass'));
  const [profile, setProfile]         = useState(null);
  const [coinBalance, setCoinBalance] = useState(null);
  const [loading, setLoading]         = useState(true);
  const [editing, setEditing]         = useState(false);
  const [editingBank, setEditingBank] = useState(false);
  const [savingInfo, setSavingInfo]   = useState(false);
  const [savingBank, setSavingBank]   = useState(false);
  const [chequeFile, setChequeFile]   = useState(null);
  const [letterFile, setLetterFile]   = useState(null);
  const [copied, setCopied]           = useState(false);
  const [copiedLink, setCopiedLink]   = useState(false);
  // Optional bank for the customer referral link: ?bank=<code> shows the customer only that bank.
  const [linkBank, setLinkBank]       = useState(null);
  const [linkBanks, setLinkBanks]     = useState([]);
  const [deleteModal, setDeleteModal] = useState(false);
  const [deleting, setDeleting]       = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarInputRef = useRef(null);

  const [infoForm]    = Form.useForm();
  const [bankForm]    = Form.useForm();
  const [deleteForm]  = Form.useForm();

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/auth/profile');
      setProfile(data.user);
      // Coins are an agent feature (super agents are agents too); the balance comes from the coins API.
      if (data.user?.role === 'agent') {
        api.get('/coins/me').then(({ data: c }) => setCoinBalance(c.balance ?? 0)).catch(() => {});
        loadLinkBanks();
      }
    } catch {
      message.error('Failed to load profile');
    } finally {
      setLoading(false);
    }
  };

  // Banks offered in the referral link dropdown: the same banks the normal referral form
  // lists in its Bank field, i.e. banks with a card or loan switched on for referrals.
  // Account products are left out: they have no referral switch, so they added every bank.
  const loadLinkBanks = () => {
    Promise.all(['card-products', 'loan-products'].map((path) =>
      api.get(`/public/${path}`, { params: { referralOnly: 1 } }).then(({ data }) => data).catch(() => [])))
      .then((lists) => {
        const seen = new Map();
        // Link value = the bank's short code (?bank=ENBD); the long id only if a bank has no code yet.
        lists.flat().forEach((p) => { if (p.bank?._id && p.bank.isActive !== false) seen.set(p.bank.code || p.bank._id, p.bank.name); });
        setLinkBanks([...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)));
      });
  };

  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (searchParams.has('uaepass')) setSearchParams((p) => { p.delete('uaepass'); return p; }, { replace: true });
  }, [searchParams, setSearchParams]);

  const startEdit = () => {
    infoForm.setFieldsValue({ name: profile.name, phone: profile.phone || '', emiratesId: profile.emiratesId || '' });
    setEditing(true);
  };
  const cancelEdit = () => { infoForm.resetFields(); setEditing(false); };

  const saveInfo = async () => {
    const values = await infoForm.validateFields();
    setSavingInfo(true);
    try {
      const result = await dispatch(updateProfile(values)).unwrap();
      setProfile((p) => ({ ...p, name: result.name, phone: result.phone, emiratesId: result.emiratesId }));
      message.success('Profile updated');
      setEditing(false);
    } catch (err) {
      message.error(err || 'Update failed');
    } finally {
      setSavingInfo(false);
    }
  };

  const startEditBank = () => {
    bankForm.setFieldsValue({
      accountHolderName: profile.bankDetails?.accountHolderName || '',
      bankName: profile.bankDetails?.bankName || '',
      accountNumber: profile.bankDetails?.accountNumber || '',
      iban: profile.bankDetails?.iban || '',
      swiftCode: profile.bankDetails?.swiftCode || '',
      confirmedCorrect: false,
    });
    setChequeFile(null);
    setLetterFile(null);
    setEditingBank(true);
  };
  const cancelEditBank = () => { bankForm.resetFields(); setChequeFile(null); setLetterFile(null); setEditingBank(false); };

  const saveBank = async () => {
    let values;
    try { values = await bankForm.validateFields(); } catch { return; }
    const b = profile.bankDetails || {};
    if (!chequeFile && !b.chequeCopy) { message.error('Please upload your cheque copy'); return; }
    if (!letterFile && !b.bankLetter) { message.error('Please upload your bank letter'); return; }
    setSavingBank(true);
    try {
      const fd = new FormData();
      ['accountHolderName', 'bankName', 'accountNumber', 'iban', 'swiftCode'].forEach((k) => fd.append(k, values[k] || ''));
      fd.append('confirmedCorrect', 'true');
      if (chequeFile) fd.append('chequeCopy', chequeFile);
      if (letterFile) fd.append('bankLetter', letterFile);
      const { data } = await api.patch('/auth/bank-details', fd);
      setProfile((p) => ({ ...p, bankDetails: data.bankDetails }));
      message.success('Bank details submitted for verification');
      setChequeFile(null);
      setLetterFile(null);
      setEditingBank(false);
    } catch (err) {
      message.error(err?.response?.data?.message || 'Update failed');
    } finally {
      setSavingBank(false);
    }
  };

  const uploadAvatar = async (file) => {
    setUploadingAvatar(true);
    try {
      const formData = new FormData();
      formData.append('avatar', file);
      const result = await dispatch(updateProfile(formData)).unwrap();
      setProfile((p) => ({ ...p, avatar: result.avatar }));
      message.success('Photo updated');
    } catch (err) {
      message.error(err || 'Upload failed');
    } finally {
      setUploadingAvatar(false);
    }
    return false;
  };

  const removeAvatar = async () => {
    setUploadingAvatar(true);
    try {
      const formData = new FormData();
      formData.append('removeAvatar', 'true');
      const result = await dispatch(updateProfile(formData)).unwrap();
      setProfile((p) => ({ ...p, avatar: result.avatar }));
      message.success('Photo removed');
    } catch (err) {
      message.error(err || 'Remove failed');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const confirmDelete = async (values) => {
    setDeleting(true);
    try {
      await api.delete('/auth/account', { data: { password: values.password } });
      message.success('Account deleted. Goodbye!');
      setDeleteModal(false);
      dispatch(logout());
      navigate('/login', { replace: true });
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to delete account');
    } finally {
      setDeleting(false);
    }
  };

  const copyCode = () => {
    navigator.clipboard.writeText(profile.referralCode || '');
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  };
  const referralLink = profile?.referralCode
    ? `${window.location.origin}/ref/${profile.referralCode}${linkBank ? `?bank=${linkBank}` : ''}`
    : '';
  const copyLink = () => {
    navigator.clipboard.writeText(referralLink);
    setCopiedLink(true); setTimeout(() => setCopiedLink(false), 2000);
  };

  if (loading || !profile) {
    return <div style={{ maxWidth: 860, margin: '0 auto', height: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>Loading…</div>;
  }

  const displayName = (profile.isSmallAgency && profile.companyName) || profile.name;
  const initials = (displayName || profile.email || '?').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const role = profile.role;
  const bd = profile.bankDetails || {};
  const hasBankDetails = bd.accountHolderName || bd.bankName || bd.accountNumber || bd.iban || bd.chequeCopy || bd.bankLetter;
  const avatarBg = ROLE_BG[role] || '#7C3AED';

  return (
    <div style={{ maxWidth: 860, margin: '0 auto' }}>

      {/* Hero header */}
      <div style={{
        background: 'linear-gradient(135deg,#ede9fe 0%,#f5f3ff 100%)',
        border: '1px solid #ddd6fe',
        borderRadius: 16,
        padding: '28px 28px 24px',
        marginBottom: 20,
        boxShadow: '0 2px 12px rgba(124,58,237,0.07)',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 20,
      }}>
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <Avatar
            size={72}
            src={profile.avatar ? `${UPLOADS_BASE}/avatars/${profile.avatar}` : undefined}
            style={{ background: avatarBg, fontSize: 26, fontWeight: 800, boxShadow: `0 4px 16px ${avatarBg}55` }}
          >
            {initials}
          </Avatar>
          {(role === 'agency' || role === 'agent') && (
            <>
              <input
                ref={avatarInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) uploadAvatar(file);
                  e.target.value = '';
                }}
              />
              <Dropdown
                trigger={['click']}
                menu={{
                  items: [
                    { key: 'upload', label: 'Upload new photo', icon: <CameraOutlined /> },
                    { key: 'remove', label: 'Remove photo', icon: <DeleteOutlined />, danger: true, disabled: !profile.avatar },
                  ],
                  onClick: ({ key }) => {
                    if (key === 'upload') avatarInputRef.current?.click();
                    if (key === 'remove') {
                      Modal.confirm({
                        title: 'Remove profile photo?',
                        okText: 'Remove',
                        okButtonProps: { danger: true },
                        onOk: removeAvatar,
                      });
                    }
                  },
                }}
              >
                <Tooltip title="Change photo">
                  <Button
                    shape="circle"
                    size="small"
                    icon={<CameraOutlined />}
                    loading={uploadingAvatar}
                    style={{ position: 'absolute', bottom: -4, right: -4, boxShadow: '0 2px 6px rgba(0,0,0,0.2)' }}
                  />
                </Tooltip>
              </Dropdown>
            </>
          )}
        </div>
        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700, fontSize: 20, color: '#0f172a' }}>{displayName || '—'}</span>
            <span style={{ fontSize: 11, fontWeight: 700, color: ROLE_TEXT[role], background: ROLE_LIGHT[role], borderRadius: 999, padding: '3px 10px', border: `1px solid ${ROLE_TEXT[role]}22` }}>
              {profile.isSmallAgency ? 'Small Agency' : ROLE_LABELS[role]}
            </span>
            <span style={{ fontSize: 11, fontWeight: 700, color: profile.isActive ? '#15803d' : '#64748b', background: profile.isActive ? '#f0fdf4' : '#f1f5f9', borderRadius: 999, padding: '3px 10px', border: `1px solid ${profile.isActive ? '#86efac' : '#e2e8f0'}` }}>
              {profile.isActive ? 'Active' : 'Inactive'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, color: '#64748b', display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, wordBreak: 'break-word' }}>
              <MailOutlined style={{ fontSize: 12 }} />{profile.email}
            </span>
            {profile.phone && (
              <span style={{ fontSize: 13, color: '#64748b', display: 'flex', alignItems: 'center', gap: 5 }}>
                <PhoneOutlined style={{ fontSize: 12 }} />{profile.phone}
              </span>
            )}
            <span style={{ fontSize: 13, color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 5 }}>
              <CalendarOutlined style={{ fontSize: 12 }} />
              Joined {new Date(profile.createdAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
            </span>
          </div>
        </div>
        {role === 'agent' && coinBalance !== null && (
          <div style={{
            flexShrink: 0, background: '#fff', border: '1px solid #fde68a', borderRadius: 12,
            padding: '10px 18px', textAlign: 'center', boxShadow: '0 1px 4px rgba(180,83,9,0.08)',
          }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: '#b45309', marginBottom: 2 }}>Coins balance</div>
            <div style={{ fontSize: 22, fontWeight: 800, color: '#0f172a', lineHeight: 1.2, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              <span aria-hidden="true" style={{
                width: 18, height: 18, borderRadius: '50%', flexShrink: 0,
                background: 'radial-gradient(circle at 35% 35%, #fde68a 0%, #f59e0b 60%, #b45309 100%)',
                boxShadow: 'inset 0 0 0 2px #fbbf24',
              }} />
              {coinBalance.toLocaleString()}
            </div>
          </div>
        )}
      </div>

      <Row gutter={20}>
        <Col xs={24} lg={14}>

          {/* Profile info */}
          <Section>
            <SectionHeader
              title="Profile Information"
              action={!editing && role !== 'agent' && <Button size="small" icon={<EditOutlined />} type="text" onClick={startEdit} style={{ color: '#7C3AED' }}>Edit</Button>}
            />
            {editing ? (
              <div style={{ padding: 20 }}>
                <Form form={infoForm} layout="vertical">
                  <Form.Item name="name" label="Full Name" rules={[{ required: true }]}>
                    <Input prefix={<UserOutlined style={{ color: '#94a3b8' }} />} placeholder="Your name" />
                  </Form.Item>
                  <Form.Item name="phone" label="Phone">
                    <Input prefix={<PhoneOutlined style={{ color: '#94a3b8' }} />} placeholder="+971 50 000 0000" />
                  </Form.Item>
                  <Form.Item name="emiratesId" label="Emirates ID">
                    <Input prefix={<IdcardOutlined style={{ color: '#94a3b8' }} />} placeholder="784-XXXX-XXXXXXX-X" />
                  </Form.Item>
                  <Space>
                    <Button type="primary" icon={<SaveOutlined />} loading={savingInfo} onClick={saveInfo}>Save</Button>
                    <Button icon={<CloseOutlined />} onClick={cancelEdit}>Cancel</Button>
                  </Space>
                </Form>
              </div>
            ) : (
              <div>
                {/* UAE PASS titleEN (Mr, Ms…), read-only; "—" when UAE PASS gave none (2026-12-15). */}
                <InfoRow icon={<UserOutlined />} label="Title" value={profile.uaepassTitle} />
                <InfoRow icon={<UserOutlined />}    label="Full Name"   value={profile.name} />
                {profile.isSmallAgency && <InfoRow icon={<BankOutlined />} label="Company" value={profile.companyName} />}
                <InfoRow icon={<MailOutlined />}    label="Email"       value={profile.email} />
                <InfoRow icon={<PhoneOutlined />}   label="Phone"       value={profile.phone} />
                <InfoRow icon={<IdcardOutlined />}  label="Emirates ID" value={profile.emiratesId} />
              </div>
            )}
          </Section>

          {role === 'agent' && (
            <Section>
              <SectionHeader title="Sign in with UAE PASS" />
              <UaePassConnect connected={!!profile.uaepassSub} result={uaePassResult} />
            </Section>
          )}

          {/* Bank details — agents only */}
          {role === 'agent' && (
            <Section>
              <SectionHeader
                title={<span><BankOutlined style={{ marginRight: 6, color: '#7C3AED' }} />Bank Details</span>}
                action={!editingBank && <Button size="small" icon={<EditOutlined />} type="text" onClick={startEditBank} style={{ color: '#7C3AED' }}>Edit</Button>}
              />
              {editingBank ? (
                <div style={{ padding: 20 }}>
                  <Form form={bankForm} layout="vertical">
                    <Form.Item name="accountHolderName" label="Account Holder Name">
                      <Input placeholder="As per bank records" />
                    </Form.Item>
                    <Form.Item name="bankName" label="Bank Name">
                      <Input placeholder="e.g. Emirates NBD" />
                    </Form.Item>
                    <Form.Item name="accountNumber" label="Account Number">
                      <Input placeholder="Account number" />
                    </Form.Item>
                    <Form.Item name="iban" label="IBAN">
                      <Input placeholder="AE000000000000000000000" />
                    </Form.Item>
                    <Form.Item name="swiftCode" label="SWIFT / BIC Code">
                      <Input placeholder="e.g. EBILAEAD" />
                    </Form.Item>
                    <Form.Item
                      label={<span>Cheque Copy <Tooltip title="Upload a clear photo or scan of a cancelled cheque (or the cheque leaf) from the same bank account. The account holder name and account number must be visible. JPG, PNG or PDF, max 10MB."><InfoCircleOutlined style={{ color: '#7C3AED' }} /></Tooltip></span>}
                      required
                      extra={!chequeFile && bd.chequeCopy ? 'A cheque copy is already uploaded. Choose a file only to replace it.' : undefined}
                    >
                      <Upload
                        accept=".jpg,.jpeg,.png,.pdf" maxCount={1}
                        fileList={chequeFile ? [chequeFile] : []}
                        beforeUpload={(f) => { setChequeFile(f); return false; }}
                        onRemove={() => setChequeFile(null)}
                      >
                        <Button icon={<UploadOutlined />}>Select cheque copy</Button>
                      </Upload>
                    </Form.Item>
                    <Form.Item
                      label={<span>Bank Letter <Tooltip title="Upload an account confirmation / IBAN letter issued and stamped by your bank, showing your name, account number and IBAN. JPG, PNG or PDF, max 10MB."><InfoCircleOutlined style={{ color: '#7C3AED' }} /></Tooltip></span>}
                      required
                      extra={!letterFile && bd.bankLetter ? 'A bank letter is already uploaded. Choose a file only to replace it.' : undefined}
                    >
                      <Upload
                        accept=".jpg,.jpeg,.png,.pdf" maxCount={1}
                        fileList={letterFile ? [letterFile] : []}
                        beforeUpload={(f) => { setLetterFile(f); return false; }}
                        onRemove={() => setLetterFile(null)}
                      >
                        <Button icon={<UploadOutlined />}>Select bank letter</Button>
                      </Upload>
                    </Form.Item>
                    <Form.Item
                      name="confirmedCorrect" valuePropName="checked"
                      rules={[{ validator: (_, v) => (v ? Promise.resolve() : Promise.reject(new Error('Please confirm the information is correct'))) }]}
                    >
                      <Checkbox>The information given by me is correct</Checkbox>
                    </Form.Item>
                    <Space>
                      <Button type="primary" icon={<SaveOutlined />} loading={savingBank} onClick={saveBank}>Save</Button>
                      <Button icon={<CloseOutlined />} onClick={cancelEditBank}>Cancel</Button>
                    </Space>
                  </Form>
                </div>
              ) : hasBankDetails ? (
                <div>
                  <InfoRow icon={<UserOutlined />} label="Account Holder" value={bd.accountHolderName} />
                  <InfoRow icon={<BankOutlined />} label="Bank"           value={bd.bankName} />
                  <InfoRow icon={<IdcardOutlined />} label="Account No."  value={bd.accountNumber} />
                  <InfoRow icon={<IdcardOutlined />} label="IBAN"         value={bd.iban} />
                  <InfoRow icon={<IdcardOutlined />} label="SWIFT"        value={bd.swiftCode} />
                  <InfoRow icon={<FilePdfOutlined />} label="Cheque Copy" value={bd.chequeCopy ? <PrivateFileLink folder="bank-docs" name={bd.chequeCopy}>View</PrivateFileLink> : 'Not uploaded'} />
                  <InfoRow icon={<FileImageOutlined />} label="Bank Letter" value={bd.bankLetter ? <PrivateFileLink folder="bank-docs" name={bd.bankLetter}>View</PrivateFileLink> : 'Not uploaded'} />
                  <InfoRow
                    icon={<CheckCircleOutlined />} label="Verification"
                    value={
                      bd.verificationStatus === 'approved' ? (
                        <span><Tag color="green">Approved</Tag><span style={{ fontSize: 11, color: '#64748b' }}>by {bd.verifiedBy?.name || bd.verifiedBy?.email || 'MySilah'}{bd.verifiedAt ? ` · ${new Date(bd.verifiedAt).toLocaleDateString()}` : ''}</span></span>
                      ) : bd.verificationStatus === 'rejected' ? (
                        <span><Tag color="red" icon={<CloseCircleOutlined />}>Rejected</Tag><span style={{ fontSize: 11, color: '#b91c1c' }}>{bd.rejectReason}</span></span>
                      ) : bd.verificationStatus === 'pending' ? (
                        <Tag color="gold" icon={<ClockCircleOutlined />}>Pending verification</Tag>
                      ) : <Tag>Documents required</Tag>
                    }
                  />
                </div>
              ) : (
                <div style={{ textAlign: 'center', padding: '32px 0' }}>
                  <BankOutlined style={{ fontSize: 32, color: '#e9d5ff', marginBottom: 10 }} />
                  <div style={{ color: '#94a3b8', fontSize: 13, marginBottom: 12 }}>No bank details added yet</div>
                  <Button type="dashed" icon={<EditOutlined />} onClick={startEditBank}>Add Bank Details</Button>
                </div>
              )}
            </Section>
          )}

        </Col>

        <Col xs={24} lg={10}>

          {/* Agent details + referral */}
          {role === 'agent' && (
            <Section>
              <SectionHeader title={profile.isSmallAgency ? 'Small Agency Details' : 'Agent Details'} />
              <div>
                {profile.referredBy && (
                  <InfoRow icon={<UserOutlined />} label="Referred By" value={profile.referredBy.name || profile.referredBy.email} />
                )}
                {profile.isSuperAgent && (
                  <InfoRow icon={<IdcardOutlined />} label={profile.isSmallAgency ? 'Join Code' : 'Super Agent Code'} value={<span style={{ fontFamily: 'monospace', fontWeight: 800, color: '#7c3aed', letterSpacing: 1 }}>{profile.superAgentCode}</span>} />
                )}
                {profile.isSmallAgency && (
                  <div style={{ fontSize: 12, color: '#64748b', padding: '10px 20px' }}>Your agents join you with this code.</div>
                )}
                {profile.superAgent && (
                  <InfoRow icon={<UserOutlined />} label={isSmallPartner(profile.superAgent) ? 'Small Agency' : 'Super Agent'} value={partnerName(profile.superAgent)} />
                )}
              </div>
              {!profile.isSuperAgent && !profile.superAgent && !profile.agency && (
                <JoinSuperAgent onJoined={(sa) => setProfile((p) => ({ ...p, superAgent: sa }))} />
              )}
              {profile.referralCode && (
                <div style={{ padding: '12px 20px', borderTop: '1px solid #f1f5f9' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 8 }}>
                    Customer Referral Link
                  </div>
                  <Select
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    placeholder="All banks (optional: pick one bank)"
                    value={linkBank}
                    onChange={(v) => { setLinkBank(v ?? null); setCopiedLink(false); }}
                    options={linkBanks}
                    style={{ width: '100%', marginBottom: 8 }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#f8fafc', borderRadius: 10, padding: '9px 12px', border: '1px solid #e2e8f0' }}>
                    <LinkOutlined style={{ color: '#7C3AED', flexShrink: 0 }} />
                    <span style={{ flex: 1, fontSize: 12, color: '#7C3AED', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {referralLink}
                    </span>
                    <Tooltip title={copiedLink ? 'Copied!' : 'Copy link'}>
                      <Button
                        size="small"
                        icon={copiedLink ? <CheckOutlined /> : <CopyOutlined />}
                        type={copiedLink ? 'primary' : 'default'}
                        onClick={copyLink}
                      />
                    </Tooltip>
                  </div>
                </div>
              )}
            </Section>
          )}

          {role === 'employee' && profile.agency && (
            <Section>
              <SectionHeader title="Agency" />
              <InfoRow icon={<UserOutlined />}  label="Name"  value={profile.agency.name} />
              <InfoRow icon={<MailOutlined />}  label="Email" value={profile.agency.email} />
              {profile.agency.phone && <InfoRow icon={<PhoneOutlined />} label="Phone" value={profile.agency.phone} />}
            </Section>
          )}

          {role !== 'agent' && (
            <Section>
              <SectionHeader title="Account Status" />
              <InfoRow icon={<UserOutlined />}    label="Status" value={<Tag color={profile.isActive ? 'green' : 'default'}>{profile.isActive ? 'Active' : 'Inactive'}</Tag>} />
              <InfoRow icon={<IdcardOutlined />}  label="Role"   value={<Tag color="purple">{ROLE_LABELS[role]}</Tag>} />
              <InfoRow icon={<CalendarOutlined />} label="Member Since" value={new Date(profile.createdAt).toLocaleDateString(undefined, { day: '2-digit', month: 'long', year: 'numeric' })} />
            </Section>
          )}

          {/* Delete Account — agents only */}
          {role === 'agent' && (
            <Section style={{ border: '1px solid #fecaca', borderTop: '3px solid #dc2626', boxShadow: '0 2px 12px rgba(220,38,38,0.07)' }}>
              <SectionHeader title={<span style={{ color: '#dc2626' }}><WarningOutlined style={{ marginRight: 6 }} />Danger Zone</span>} />
              <div style={{ padding: '16px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13, color: '#0f172a', marginBottom: 2 }}>Delete Account</div>
                  <div style={{ fontSize: 12, color: '#64748b' }}>Permanently deactivates your account. Your leads remain in the system.</div>
                </div>
                <Button
                  danger
                  icon={<DeleteOutlined />}
                  onClick={() => { deleteForm.resetFields(); setDeleteModal(true); }}
                  style={{ fontWeight: 600, borderRadius: 8, flexShrink: 0 }}
                >
                  Delete My Account
                </Button>
              </div>
            </Section>
          )}

        </Col>
      </Row>

      {/* Delete confirmation modal */}
      <Modal
        open={deleteModal}
        onCancel={() => setDeleteModal(false)}
        footer={null}
        centered
        width={420}
        title={<span style={{ color: '#dc2626' }}><DeleteOutlined style={{ marginRight: 8 }} />Delete Account</span>}
      >
        <Alert
          type="error"
          showIcon
          message="This action cannot be undone"
          description="Your account will be permanently deactivated and you will be logged out immediately."
          style={{ marginBottom: 20, borderRadius: 8 }}
        />
        <Form form={deleteForm} layout="vertical" onFinish={confirmDelete}>
          <Form.Item
            name="password"
            label={<span style={{ fontWeight: 600 }}>Confirm your password</span>}
            rules={[{ required: true, message: 'Password is required' }]}
          >
            <Input.Password placeholder="Enter your password to confirm" size="large" style={{ borderRadius: 8 }} />
          </Form.Item>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
            <Button onClick={() => setDeleteModal(false)} style={{ borderRadius: 8 }}>Cancel</Button>
            <Button danger type="primary" htmlType="submit" loading={deleting} icon={<DeleteOutlined />} style={{ borderRadius: 8, fontWeight: 600 }}>
              Yes, Delete My Account
            </Button>
          </div>
        </Form>
      </Modal>
    </div>
  );
}
