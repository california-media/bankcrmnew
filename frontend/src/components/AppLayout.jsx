import { useState } from 'react';
import { Layout, Menu, Avatar, Dropdown, Typography, Badge, Popover, Button, Space, theme, ConfigProvider, Grid, Modal, Form, Input, message } from 'antd';
import {
  DashboardOutlined, BankOutlined, TeamOutlined, FileAddOutlined,
  UnorderedListOutlined, LogoutOutlined, UserOutlined, DollarOutlined,
  AuditOutlined, IdcardOutlined, CreditCardOutlined, FundOutlined,
  DownOutlined, InboxOutlined, AppstoreOutlined,
  BellOutlined, PlusCircleOutlined, CheckCircleOutlined, MenuOutlined,
  UserAddOutlined, SyncOutlined, MessageOutlined, ProjectOutlined, WalletOutlined,
  SettingOutlined, MailOutlined, NotificationOutlined, ReadOutlined, FileProtectOutlined,
  BarChartOutlined, StarOutlined, RiseOutlined, LockOutlined, GiftOutlined, FolderOutlined,
  CustomerServiceOutlined, ApartmentOutlined, RollbackOutlined, SendOutlined, ShopOutlined,
} from '@ant-design/icons';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { logout, updateProfile } from '../store/slices/authSlice';
import { NotificationsProvider, useNotificationsContext } from '../contexts/NotificationsContext';
import { withDirham } from '../utils/dirham';
import GlobalSearch from './GlobalSearch';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';

dayjs.extend(relativeTime);

const UPLOADS_BASE = import.meta.env.VITE_UPLOADS_BASE || (import.meta.env.VITE_API_URL || 'http://localhost:5000/api').replace(/\/api$/, '/uploads');

const { Header, Sider, Content } = Layout;

// Roles that have a /<role>/notifications page.
const NOTIFICATION_PAGE_ROLES = ['admin', 'agency', 'agent', 'employee'];
const { useBreakpoint } = Grid;

const TYPE_ICONS = {
  lead_created:            <PlusCircleOutlined />,
  status_changed:          <CheckCircleOutlined />,
  lead_assigned:           <UserAddOutlined />,
  employee_status_updated: <SyncOutlined />,
  note_added:              <MessageOutlined />,
  commission_payable:      <DollarOutlined />,
  reward_clawed_back:      <RollbackOutlined />,
  announcement:            <NotificationOutlined />,
};

const TYPE_COLORS = {
  lead_created:            '#7C3AED',
  status_changed:          '#16a34a',
  lead_assigned:           '#0EA5E9',
  employee_status_updated: '#0891b2',
  note_added:              '#d97706',
  commission_payable:      '#16a34a',
  reward_clawed_back:      '#dc2626',
  announcement:            '#7C3AED',
};

const menusByRole = {
  admin: [
    { key: '/admin',                   icon: <DashboardOutlined />,    label: <Link to="/admin">Overview</Link> },
    { key: '/admin/leads',             icon: <AuditOutlined />,        label: <Link to="/admin/leads">All Leads</Link> },
    { key: '/admin/agents',            icon: <IdcardOutlined />,       label: <Link to="/admin/agents">Agents</Link> },
    { key: '/admin/super-agents',      icon: <ApartmentOutlined />,    label: <Link to="/admin/super-agents">Super Agents</Link> },
    { key: '/admin/small-agencies',    icon: <ShopOutlined />,         label: <Link to="/admin/small-agencies">Small Agencies</Link> },
    { key: '/admin/agencies',          icon: <TeamOutlined />,         label: <Link to="/admin/agencies">Agencies</Link> },
    { key: '/admin/banks',             icon: <BankOutlined />,         label: <Link to="/admin/banks">Banks</Link> },
    { key: '/admin/card-products',     icon: <CreditCardOutlined />,   label: <Link to="/admin/card-products">Card Products</Link> },
    { key: '/admin/loan-products',     icon: <FundOutlined />,         label: <Link to="/admin/loan-products">Loan Products</Link> },
    { key: '/admin/account-products',  icon: <BankOutlined />,         label: <Link to="/admin/account-products">Account Products</Link> },
    { key: '/admin/featured-products', icon: <StarOutlined />,         label: <Link to="/admin/featured-products">Featured Products</Link> },
    { key: '/admin/product-of-month',  icon: <GiftOutlined />,         label: <Link to="/admin/product-of-month">Product of the Month</Link> },
    { key: '/admin/payouts',           icon: <DollarOutlined />,       label: <Link to="/admin/payouts">Payouts</Link> },
    { key: '/admin/receive',           icon: <InboxOutlined />,        label: <Link to="/admin/receive">Receive</Link> },
    { key: '/admin/agency-ledger',     icon: <WalletOutlined />,       label: <Link to="/admin/agency-ledger">Agency Ledger</Link> },
    { key: '/admin/credit-notes',      icon: <FileAddOutlined />,      label: <Link to="/admin/credit-notes">Credit Notes</Link> },
    { key: '/admin/invoices',          icon: <FileAddOutlined />,      label: <Link to="/admin/invoices">Invoices</Link> },
    { key: '/admin/employee-statuses', icon: <UnorderedListOutlined />,label: <Link to="/admin/employee-statuses">Lead Status</Link> },
    { key: '/admin/pipeline',          icon: <ProjectOutlined />,      label: <Link to="/admin/pipeline">Pipeline</Link> },
    { key: '/admin/consent-logs',      icon: <MessageOutlined />,      label: <Link to="/admin/consent-logs">Consent Logs</Link> },
    { key: '/admin/bucket-requests',   icon: <WalletOutlined />,       label: <Link to="/admin/bucket-requests">Bucket Requests</Link> },
    { key: '/admin/inquiries',         icon: <MailOutlined />,         label: <Link to="/admin/inquiries">Requests</Link> },
    { key: '/admin/support',           icon: <CustomerServiceOutlined />, label: <Link to="/admin/support">Support Tickets</Link> },
    { key: '/admin/notifications',     icon: <BellOutlined />,         label: <Link to="/admin/notifications">Notifications</Link> },
    { key: '/admin/notices',           icon: <NotificationOutlined />, label: <Link to="/admin/notices">Notices</Link> },
    { key: '/admin/notification-center', icon: <SendOutlined />,       label: <Link to="/admin/notification-center">Notification Center</Link> },
    { key: '/admin/blog',              icon: <ReadOutlined />,         label: <Link to="/admin/blog">Blog Posts</Link> },
    { key: '/admin/legal-pages',       icon: <FileProtectOutlined />,  label: <Link to="/admin/legal-pages">Legal Pages</Link> },
    { key: '/admin/reports-group',      icon: <BarChartOutlined />,     label: 'Reports', children: [
      { key: '/admin/reports',          icon: <BarChartOutlined />,     label: <Link to="/admin/reports">Performance Report</Link> },
      { key: '/admin/margin-report',    icon: <RiseOutlined />,         label: <Link to="/admin/margin-report">Margin Report</Link> },
    ] },
    { key: '/admin/manage-admins',     icon: <IdcardOutlined />,       label: <Link to="/admin/manage-admins">Roles & Permissions</Link> },
    { key: '/admin/coins',             icon: <DollarOutlined />,       label: <Link to="/admin/coins">Coins & Vouchers</Link> },
    { key: '/admin/companies',         icon: <ApartmentOutlined />,    label: <Link to="/admin/companies">Companies</Link> },
    { key: '/admin/email-settings',    icon: <SettingOutlined />,      label: <Link to="/admin/email-settings">Email Settings</Link> },
    { key: '/admin/resources',         icon: <FolderOutlined />,       label: <Link to="/admin/resources">Resources</Link> },
  ],
  agent: [
    { key: '/agent',                  icon: <DashboardOutlined />,    label: <Link to="/agent">Dashboard</Link> },
    { key: '/agent/leads',            icon: <UnorderedListOutlined />,label: <Link to="/agent/leads">My Leads</Link> },
    { key: '/agent/leads/new',        icon: <FileAddOutlined />,      label: <Link to="/agent/leads/new">New Lead</Link> },
    { key: '/agent/commissions',      icon: <DollarOutlined />,       label: <Link to="/agent/commissions">Payouts</Link> },
    { key: '/agent/products',         icon: <AppstoreOutlined />,     label: <Link to="/agent/products">Products</Link> },
    { key: '/agent/reports',          icon: <BarChartOutlined />,     label: <Link to="/agent/reports">Reports</Link> },
    { key: '/agent/notifications',    icon: <BellOutlined />,         label: <Link to="/agent/notifications">Notifications</Link> },
    { key: '/agent/settings',         icon: <SettingOutlined />,      label: <Link to="/agent/settings">Settings</Link> },
    { key: '/agent/resources',        icon: <FolderOutlined />,       label: <Link to="/agent/resources">Resources</Link> },
    { key: '/agent/support',          icon: <CustomerServiceOutlined />, label: <Link to="/agent/support">Support</Link> },
  ],
  agency: [
    { key: '/agency',                 icon: <DashboardOutlined />,    label: <Link to="/agency">Dashboard</Link> },
    { key: '/agency/leads',           icon: <AuditOutlined />,        label: <Link to="/agency/leads">Lead Queue</Link> },
    { key: '/agency/pipeline',        icon: <ProjectOutlined />,      label: <Link to="/agency/pipeline">Pipeline</Link> },
    { key: '/agency/employees',       icon: <TeamOutlined />,         label: <Link to="/agency/employees">Employees</Link> },
    { key: '/agency/agents',          icon: <IdcardOutlined />,       label: <Link to="/agency/agents">Agents</Link> },
    { key: '/agency/leads/new',       icon: <FileAddOutlined />,      label: <Link to="/agency/leads/new">New Lead</Link> },
    { key: '/agency/payouts',         icon: <DollarOutlined />,       label: <Link to="/agency/payouts">Payouts</Link> },
    { key: '/agency/invoices',        icon: <FileAddOutlined />,      label: <Link to="/agency/invoices">Invoices</Link> },
    { key: '/agency/consent-logs',    icon: <MessageOutlined />,      label: <Link to="/agency/consent-logs">Consent Logs</Link> },
    { key: '/agency/notifications',   icon: <BellOutlined />,         label: <Link to="/agency/notifications">Notifications</Link> },
    { key: '/agency/reports',         icon: <BarChartOutlined />,     label: <Link to="/agency/reports">Reports</Link> },
    { key: '/agency/roles-permissions', icon: <IdcardOutlined />,     label: <Link to="/agency/roles-permissions">Roles & Permissions</Link> },
    { key: '/agency/resources',       icon: <FolderOutlined />,       label: <Link to="/agency/resources">Resources</Link> },
    { key: '/agency/support',         icon: <CustomerServiceOutlined />, label: <Link to="/agency/support">Support</Link> },
  ],
  employee: [
    { key: '/employee',               icon: <DashboardOutlined />,    label: <Link to="/employee">Dashboard</Link> },
    { key: '/employee/leads',         icon: <UnorderedListOutlined />,label: <Link to="/employee/leads">My Leads</Link> },
    { key: '/employee/pipeline',      icon: <ProjectOutlined />,      label: <Link to="/employee/pipeline">Pipeline</Link> },
    { key: '/employee/consent-logs',  icon: <MessageOutlined />,      label: <Link to="/employee/consent-logs">Consent Logs</Link> },
    { key: '/employee/notifications', icon: <BellOutlined />,         label: <Link to="/employee/notifications">Notifications</Link> },
    { key: '/employee/resources',     icon: <FolderOutlined />,       label: <Link to="/employee/resources">Resources</Link> },
    { key: '/employee/support',       icon: <CustomerServiceOutlined />, label: <Link to="/employee/support">Support</Link> },
  ],
  blog_editor: [
    { key: '/blog_editor',            icon: <ReadOutlined />,   label: <Link to="/blog_editor">Blog Posts</Link> },
    { key: '/blog_editor/blog',       icon: <ReadOutlined />,   label: <Link to="/blog_editor/blog">Blog Posts</Link> },
    { key: '/blog_editor/profile',    icon: <UserOutlined />,   label: <Link to="/blog_editor/profile">Profile</Link> },
    { key: '/blog_editor/support',    icon: <CustomerServiceOutlined />, label: <Link to="/blog_editor/support">Support</Link> },
  ],
};

// Admin sidebar scoping (Phase 1 — visibility only, see User.adminScope for
// the full note). null/undefined and 'coordinator' both see the full menu
// unfiltered ("all access" is the point of Coordinator); the other three
// scopes only see the menu keys listed here.
const ADMIN_SCOPE_MENU_KEYS = {
  product: ['/admin/banks', '/admin/card-products', '/admin/loan-products', '/admin/account-products', '/admin/featured-products', '/admin/product-of-month', '/admin/support'],
  leads:   ['/admin', '/admin/leads', '/admin/pipeline', '/admin/employee-statuses', '/admin/consent-logs', '/admin/reports-group', '/admin/support'],
  finance: ['/admin/small-agencies', '/admin/payouts', '/admin/receive', '/admin/bucket-requests', '/admin/reports-group', '/admin/support'],
};

// Agency Coordinator/Account Access — an 'employee' role, but filtered from
// the AGENCY menu (not the plain employee one) since they see the real
// agency-wide pages, not the CPV/Sales assigned-only view. Same Phase 1
// note as ADMIN_SCOPE_MENU_KEYS above: visibility only, backend enforces
// the real boundary per allowEmployeeTypes() in auth.middleware.js.
const AGENCY_EMPLOYEE_TYPE_MENU_KEYS = {
  coordinator: ['/agency', '/agency/leads', '/agency/pipeline', '/agency/employees', '/agency/consent-logs', '/agency/notifications', '/agency/reports', '/agency/resources', '/agency/support'],
  account:     ['/agency', '/agency/payouts', '/agency/invoices', '/agency/reports', '/agency/support'],
};

const titleByRole = { admin: 'Admin', agency: 'Agency', agent: 'Agent', employee: 'Employee', blog_editor: 'Blog Editor' };
const AGENCY_EMPLOYEE_TYPE_TITLE = { coordinator: 'Agency Coordinator', account: 'Account Access' };
const ROLE_COLORS = { admin: '#7c3aed', agency: '#1e40af', agent: '#0f766e', employee: '#b45309', blog_editor: '#0ea5e9' };

function NotifDropdown({ notifications, role, markRead, markAllRead, navigate }) {
  const recent = notifications.slice(0, 5);
  return (
    <div style={{ width: 320 }}>
      {!recent.length && (
        <div style={{ padding: '20px 16px', textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>
          No notifications yet
        </div>
      )}
      {recent.map((n) => (
        <div
          key={n._id}
          onClick={() => {
            if (n.type === 'support_ticket') navigate(`/${role}/support`);
            else if (n.lead) navigate(`/${role}/leads/${n.lead}`);
            else if (n.invoice) navigate(`/${role}/invoices`);
            if (!n.isRead) markRead([String(n._id)]);
          }}
          style={{
            padding: '10px 14px',
            cursor: (n.lead || n.invoice) ? 'pointer' : 'default',
            background: n.isRead ? 'transparent' : '#eff6ff',
            borderBottom: '1px solid #f1f5f9',
            display: 'flex', alignItems: 'flex-start', gap: 10,
          }}
        >
          <div style={{ color: TYPE_COLORS[n.type] || '#7C3AED', fontSize: 15, marginTop: 2, flexShrink: 0 }}>
            {TYPE_ICONS[n.type] || <BellOutlined />}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: n.isRead ? 400 : 600, fontSize: 13, color: '#0f172a' }}>
              {({ 'New Lead Submitted': 'New Lead', 'Lead Approved': 'Application Approved', 'Lead Disbursed': 'Application Disbursed', 'Lead Rejected': 'Application Rejected' }[n.title] || n.title)}
            </div>
            <div style={{ fontSize: 11, color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{withDirham(n.body)}</div>
            <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 2 }}>{dayjs(n.createdAt).fromNow()}</div>
          </div>
          {!n.isRead && <div style={{ width: 7, height: 7, borderRadius: '50%', background: '#3b82f6', marginTop: 5, flexShrink: 0 }} />}
        </div>
      ))}
      <div style={{ padding: '8px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid #f1f5f9' }}>
        <Button size="small" type="link" style={{ padding: 0, fontSize: 12 }} onClick={markAllRead}>
          Mark all read
        </Button>
        <Link to={`/${role}/notifications`} style={{ fontSize: 12, color: '#7C3AED' }}>View all →</Link>
      </div>
    </div>
  );
}

function AppLayoutInner() {
  const { user } = useSelector((s) => s.auth);
  const location  = useLocation();
  const navigate  = useNavigate();
  const dispatch  = useDispatch();
  const { token } = theme.useToken();
  const { notifications, unreadCount, markRead, markAllRead } = useNotificationsContext();
  const screens   = useBreakpoint();
  const isMobile  = !screens.lg;

  const [collapsed, setCollapsed] = useState(false);
  const [pwdModalOpen, setPwdModalOpen] = useState(false);
  const [savingPwd, setSavingPwd] = useState(false);
  const [pwdForm] = Form.useForm();

  const agencyEmployeeKeys = user.role === 'employee' ? AGENCY_EMPLOYEE_TYPE_MENU_KEYS[user.employeeType] : null;
  const baseItems = agencyEmployeeKeys
    ? menusByRole.agency.filter((item) => agencyEmployeeKeys.includes(item.key))
    : menusByRole[user.role] || [];
  const allowedAdminKeys = user.role === 'admin' ? ADMIN_SCOPE_MENU_KEYS[user.adminScope] : null;
  const scopedByKeys = allowedAdminKeys ? baseItems.filter((item) => allowedAdminKeys.includes(item.key)) : baseItems;
  // Coins & Vouchers, Companies, Email Settings and Notification Center are super admin only (admin with no adminScope).
  const isSuperAdmin = user.role === 'admin' && !user.adminScope;
  const SUPER_ADMIN_KEYS = ['/admin/coins', '/admin/companies', '/admin/email-settings', '/admin/notification-center'];
  const scopedItems = scopedByKeys.filter((item) => !SUPER_ADMIN_KEYS.includes(item.key) || isSuperAdmin);
  let items = user.role === 'agency' && user.canViewPayouts
    ? [...scopedItems, { key: '/agency/agent-payouts', icon: <DollarOutlined />, label: <Link to="/agency/agent-payouts">Agent Payouts</Link> }]
    : scopedItems;
  // Super agent / small agency = the agent sidebar plus the views of their agents
  if (user.role === 'agent' && user.isSuperAgent) {
    const superAgentItems = [
      { key: '/agent/sub-agents',      icon: <ApartmentOutlined />,       label: <Link to="/agent/sub-agents">{user.isSmallAgency ? 'My Agents' : 'My Sub-Agents'}</Link> },
      { key: '/agent/sub-agent-leads', icon: <AuditOutlined />,           label: <Link to="/agent/sub-agent-leads">{user.isSmallAgency ? "Agents' Leads" : 'Sub-Agent Leads'}</Link> },
      ...(user.isSmallAgency && user.canSetAgentRates
        ? [{ key: '/agent/agent-amounts', icon: <DollarOutlined />,       label: <Link to="/agent/agent-amounts">Agent Amounts</Link> }]
        : []),
    ];
    const at = items.findIndex((i) => i.key === '/agent/leads/new') + 1;
    items = [...items.slice(0, at), ...superAgentItems, ...items.slice(at)];
  }
  const effectiveTitle = agencyEmployeeKeys ? AGENCY_EMPLOYEE_TYPE_TITLE[user.employeeType] : user.isSmallAgency ? 'Small Agency' : titleByRole[user.role];
  const displayName = (user.isSmallAgency && user.companyName) || user.name || user.email;
  const notifRole = agencyEmployeeKeys ? 'agency' : user.role;
  const roleColor = ROLE_COLORS[user.role] || '#1e40af';

  const onMenuAction = ({ key }) => {
    if (key === 'logout')           { dispatch(logout()); navigate('/login'); }
    if (key === 'profile')          navigate(`/${user.role}/profile`);
    if (key === 'change-password')  { pwdForm.resetFields(); setPwdModalOpen(true); }
  };

  const savePassword = async () => {
    const values = await pwdForm.validateFields();
    if (values.newPassword !== values.confirmPassword) { message.error('Passwords do not match'); return; }
    setSavingPwd(true);
    try {
      await dispatch(updateProfile({ newPassword: values.newPassword })).unwrap();
      message.success('Password changed');
      setPwdModalOpen(false);
    } catch (err) {
      message.error(err || 'Password change failed');
    } finally {
      setSavingPwd(false);
    }
  };

  const closeSiderOnMobile = () => {
    if (isMobile) setCollapsed(true);
  };

  return (
    <Layout style={{ minHeight: '100vh' }}>
      {/* Overlay backdrop — tapping outside closes sidebar on mobile */}
      {isMobile && !collapsed && (
        <div
          onClick={() => setCollapsed(true)}
          style={{
            position: 'fixed', inset: 0, zIndex: 199,
            background: 'rgba(0,0,0,0.35)',
          }}
        />
      )}

      <Sider
        breakpoint="lg"
        collapsedWidth="0"
        collapsed={collapsed}
        onCollapse={(c) => setCollapsed(c)}
        onBreakpoint={(broken) => { if (broken) setCollapsed(true); }}
        theme="light"
        width={240}
        style={{
          background: '#ffffff',
          borderRight: '1px solid #e2e8f0',
          display: 'flex',
          flexDirection: 'column',
          position: isMobile ? 'fixed' : 'relative',
          top: 0,
          left: 0,
          height: isMobile ? '100vh' : undefined,
          zIndex: 200,
          overflow: 'auto',
        }}
        zeroWidthTriggerStyle={{
          top: 10,
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          boxShadow: '0 2px 8px rgba(0,0,0,0.10)',
          borderRadius: '0 8px 8px 0',
          color: '#374151',
          width: 32,
          height: 40,
          lineHeight: '40px',
        }}
      >
        <div style={{ padding: '16px 16px 12px' }}>
          <div>
            <Link to={`/${user.role}`} style={{ display: 'inline-block' }}>
              <img src="/mysilah.svg" alt="My Silah" style={{ height: 34, width: 'auto', objectFit: 'contain' }} />
            </Link>
            <div style={{ fontSize: 9, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 1.4, marginTop: 3, fontWeight: 500 }}>
              {effectiveTitle} Portal
            </div>
          </div>
        </div>

        <div style={{ height: 1, background: '#e2e8f0', margin: '0 12px 8px' }} />

        <div style={{ padding: '6px 12px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '7px 10px', borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
            <Avatar
              size={28}
              src={user.avatar ? `${UPLOADS_BASE}/avatars/${user.avatar}` : undefined}
              style={{ background: roleColor, fontWeight: 600, fontSize: 11, flexShrink: 0 }}
            >
              {displayName[0].toUpperCase()}
            </Avatar>
            <div style={{ minWidth: 0 }}>
              <div style={{ color: '#0f172a', fontSize: 12, fontWeight: 500, lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {displayName}
              </div>
              <div style={{ color: '#64748b', fontSize: 10, fontWeight: 400 }}>{effectiveTitle}</div>
              {user.agencyName && (
                <div style={{ color: '#7C3AED', fontSize: 10, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {user.agencyName}
                </div>
              )}
            </div>
          </div>
        </div>

        <div style={{ padding: '0 8px', flex: 1 }}>
          <div style={{ fontSize: 9, fontWeight: 500, textTransform: 'uppercase', letterSpacing: 1.4, color: '#94a3b8', padding: '0 8px', marginBottom: 4 }}>
            Navigation
          </div>
          <ConfigProvider theme={{
            token: { fontSize: 13.5 },
            components: { Menu: {
              itemColor: '#6b7280',
              itemHoverColor: '#1e293b',
              itemHoverBg: '#f1f5f9',
              itemSelectedColor: '#7C3AED',
              itemSelectedBg: '#f3e8ff',
              itemBorderRadius: 8,
              itemHeight: 38,
              itemMarginInline: 0,
              itemPaddingInline: 10,
            }},
          }}>
            <Menu
              theme="light"
              mode="inline"
              selectedKeys={[location.pathname]}
              defaultOpenKeys={items.filter(i => i.children?.some(c => c.key === location.pathname)).map(i => i.key)}
              items={items}
              style={{ borderInlineEnd: 0, background: 'transparent', fontWeight: 400 }}
              onSelect={closeSiderOnMobile}
            />
          </ConfigProvider>
        </div>

        <div style={{ padding: '12px 12px 16px', borderTop: '1px solid #e2e8f0' }}>
          <button
            onClick={() => { dispatch(logout()); navigate('/login'); }}
            style={{
              width: '100%', display: 'flex', alignItems: 'center', gap: 9,
              padding: '9px 10px', borderRadius: 8, border: 'none', background: 'transparent',
              cursor: 'pointer', fontSize: 13.5, fontWeight: 500, color: '#dc2626',
              transition: 'background 0.15s',
            }}
            onMouseEnter={e => e.currentTarget.style.background = '#fef2f2'}
            onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
          >
            <LogoutOutlined />
            Logout
          </button>
        </div>
      </Sider>

      <Layout style={{ marginLeft: isMobile ? 0 : undefined }}>
        <Header style={{
          padding: isMobile ? '0 12px' : '0 28px',
          height: 'auto',
          lineHeight: 'normal',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          borderBottom: '1px solid #e2e8f0',
          boxShadow: '0 1px 8px rgba(15,23,42,0.05)',
          position: 'sticky',
          top: 0,
          zIndex: 100,
          background: '#ffffff',
          minHeight: 56,
          gap: 8,
        }}>
          {isMobile && (
            <button
              onClick={() => setCollapsed(false)}
              style={{
                background: 'transparent', border: 'none', cursor: 'pointer',
                padding: '6px 8px', borderRadius: 8, marginRight: 4, flexShrink: 0,
                display: 'flex', alignItems: 'center', color: '#374151',
              }}
            >
              <MenuOutlined style={{ fontSize: 20 }} />
            </button>
          )}

          <div style={{ minWidth: 0, flex: '0 1 auto' }}>
            <Typography.Text style={{ fontSize: isMobile ? 13 : 14, fontWeight: 500, color: '#374151', whiteSpace: 'nowrap', display: 'block' }}>
              {user.role === 'agent' ? (user.isSmallAgency ? effectiveTitle : user.isSuperAgent ? 'Super Agent' : 'Referral Partner') : effectiveTitle} Panel
            </Typography.Text>
            {!isMobile && (
              <div style={{ fontSize: 11, color: '#b0b8c8', marginTop: 1, fontWeight: 400 }}>
                {dayjs().format('dddd, MMMM D, YYYY')}
              </div>
            )}
          </div>

          <Space size={isMobile ? 8 : 16} align="center" style={{ flexShrink: 0 }}>
            {/* Agent global search (same as the mobile app's): leads, products and pages; Ctrl/⌘ K. */}
            {user.role === 'agent' && <GlobalSearch />}
            {/* On phones the 320px popover doesn't fit beside the bell — open the full notifications page instead. */}
            {isMobile && NOTIFICATION_PAGE_ROLES.includes(notifRole) ? (
              <Badge count={unreadCount} overflowCount={99} size="small">
                <div
                  onClick={() => navigate(`/${notifRole}/notifications`)}
                  style={{ cursor: 'pointer', padding: '4px 6px', borderRadius: 8 }}
                >
                  <BellOutlined style={{ fontSize: 18, color: '#475569' }} />
                </div>
              </Badge>
            ) : (
            <Popover
              placement="bottomRight"
              trigger="click"
              title={
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', minWidth: 200 }}>
                  <span style={{ fontWeight: 700 }}>Notifications</span>
                </div>
              }
              content={
                <NotifDropdown
                  notifications={notifications}
                  role={notifRole}
                  markRead={markRead}
                  markAllRead={markAllRead}
                  navigate={navigate}
                />
              }
            >
              <Badge count={unreadCount} overflowCount={99} size="small">
                <div
                  style={{ cursor: 'pointer', padding: '4px 6px', borderRadius: 8 }}
                  onMouseEnter={e => e.currentTarget.style.background = '#f1f5f9'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <BellOutlined style={{ fontSize: 18, color: '#475569' }} />
                </div>
              </Badge>
            </Popover>
            )}

            <Dropdown menu={{ items: [
              { key: 'profile', icon: <UserOutlined />, label: 'My Profile' },
              { key: 'change-password', icon: <LockOutlined />, label: 'Change Password' },
              { type: 'divider' },
              { key: 'logout', icon: <LogoutOutlined />, label: 'Logout', danger: true },
            ], onClick: onMenuAction }}>
              <div
                style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 6 : 8, cursor: 'pointer', padding: isMobile ? '6px 4px' : '6px 10px', borderRadius: 8 }}
                onMouseEnter={e => e.currentTarget.style.background = '#f1f5f9'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
              >
                <Avatar
                  src={user.avatar ? `${UPLOADS_BASE}/avatars/${user.avatar}` : undefined}
                  style={{ backgroundColor: roleColor, fontWeight: 700, flexShrink: 0 }}
                >
                  {displayName[0].toUpperCase()}
                </Avatar>
                {!isMobile && (
                  <div style={{ lineHeight: 1.2 }}>
                    <div style={{ fontWeight: 500, fontSize: 13, color: '#0f172a' }}>{displayName}</div>
                    <div style={{ fontSize: 11, fontWeight: 400, color: token.colorTextSecondary }}>{effectiveTitle}</div>
                  </div>
                )}
                <DownOutlined style={{ fontSize: 10, color: '#94a3b8', marginLeft: 2 }} />
              </div>
            </Dropdown>
          </Space>
        </Header>

        <Content style={{
          margin: 0,
          padding: isMobile ? '14px 12px 24px' : '20px 24px 28px',
          background: 'transparent',
          minHeight: 280,
        }}>
          <div style={{ maxWidth: 1600, margin: '0 auto' }}>
            <Outlet />
          </div>
        </Content>
      </Layout>

      <Modal
        open={pwdModalOpen}
        onCancel={() => setPwdModalOpen(false)}
        footer={null}
        centered
        width={400}
        title={<span><LockOutlined style={{ marginRight: 8, color: '#7C3AED' }} />Change Password</span>}
        destroyOnClose
      >
        <Form form={pwdForm} layout="vertical">
          <Form.Item name="newPassword" label="New Password" rules={[{ required: true, min: 6, message: 'At least 6 characters' }]}>
            <Input.Password prefix={<LockOutlined style={{ color: '#94a3b8' }} />} placeholder="New password" />
          </Form.Item>
          <Form.Item name="confirmPassword" label="Confirm New Password" rules={[{ required: true, message: 'Confirm your new password' }]}>
            <Input.Password prefix={<LockOutlined style={{ color: '#94a3b8' }} />} placeholder="Repeat new password" />
          </Form.Item>
          <Button
            type="primary" loading={savingPwd} onClick={savePassword} icon={<LockOutlined />} block
            style={{ background: 'linear-gradient(90deg,#7C3AED,#0EA5E9)', border: 'none', fontWeight: 700, height: 42, borderRadius: 8, boxShadow: '0 4px 14px rgba(124,58,237,0.35)' }}
          >
            Update Password
          </Button>
        </Form>
      </Modal>
    </Layout>
  );
}

function AppLayout() {
  return (
    <NotificationsProvider>
      <AppLayoutInner />
    </NotificationsProvider>
  );
}

export default AppLayout;
