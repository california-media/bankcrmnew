import { useEffect, useState } from 'react';
import {
  Button, Table, Modal, Form, Input, InputNumber, Select, Space,
  Popconfirm, Typography, Tag, message, Divider, Upload, Tabs, Row, Col, Switch,
} from 'antd';
import { PlusOutlined, EditOutlined, DeleteOutlined, MinusCircleOutlined, SearchOutlined, UploadOutlined, SettingOutlined, CheckOutlined, CloseOutlined } from '@ant-design/icons';
import QuillEditor from '../../components/QuillEditor';

// Card content editors: default toolbar plus a link button.
const CARD_EDITOR_OPTIONS = {
  modules: {
    toolbar: [
      [{ header: [2, 3, false] }],
      ['bold', 'italic'],
      [{ list: 'ordered' }, { list: 'bullet' }],
      ['link'],
      ['clean'],
    ],
  },
};
import api from '../../api/client';
import BulkToggleBar from '../../components/BulkToggleBar';
import BadgeIconSelect from '../../components/BadgeIconSelect';
import CardTypeSelect from '../../components/CardTypeSelect';
import { cardTypeLabel, cardTypesOf } from '../../utils/cardTypes';
import { feeTypeLabel, feeTypeColors } from '../../utils/cardFee';
import { aed, aedSymbol } from '../../utils/dirham';
import { isSalaryBased, sortTiers, tierUpperSalary, tierRangeText } from '../../utils/salaryTiers';
import { withTier, onlyLowestTier } from '../../utils/tierRows';


// Placeholders mirror the website's default tooltip text (credit-cards-in-uae.html).
const WEBSITE_TOOLTIPS = [
  { name: 'feeTooltip', label: 'Annual Fee', placeholder: 'Default: text for the selected Card Fee (Free, Paid, Free*(T&C), First year Free*)' },
  { name: 'rateTooltip', label: 'Rate', placeholder: 'Default: The monthly charge on your unpaid card balance.' },
  { name: 'salaryTooltip', label: 'Minimum Salary', placeholder: 'Default: The lowest monthly salary needed to apply for this card. If you earn less, you may not qualify.' },
  { name: 'transferTooltip', label: 'Salary Transfer', placeholder: 'Default: Whether you must receive your salary in this bank to apply.' },
];

const UPLOADS_BASE = import.meta.env.VITE_UPLOADS_BASE || (import.meta.env.VITE_API_URL || 'http://localhost:8000/api').replace(/\/api$/, '/uploads');

const CARD_TYPE_COLORS = { regular: 'blue', premium: 'gold', rewards_lifestyle: 'green', cashback: 'lime', islamic: 'geekblue', travel: 'cyan', ecommerce: 'purple', legacy: 'volcano' };


function CardProducts() {
  const [cards, setCards] = useState([]);
  const [selectedRowKeys, setSelectedRowKeys] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(null);
  const [banks, setBanks] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [cardSearch, setCardSearch] = useState('');
  const [bankFilter, setBankFilter] = useState(null);
  const [agencyFilter, setAgencyFilter] = useState(null);
  const [categoryFilter, setCategoryFilter] = useState(null);
  const [fileList, setFileList] = useState([]);
  const [benefitsHtml, setBenefitsHtml] = useState('');
  const [feesHtml, setFeesHtml] = useState('');
  const [keyFeaturesHtml, setKeyFeaturesHtml] = useState('');
  const [additionalBenefitsHtml, setAdditionalBenefitsHtml] = useState('');
  const [form] = Form.useForm();
  // Form-only: Fixed = one bracket, Salary-based = 2+ tiers picked by the
  // client's salary. Not stored — a card with 2+ brackets is salary-based.
  const commissionType = Form.useWatch('commissionType', form);
  // preserve: read the stored list — in Salary-based mode the list renders a
  // table, not inputs, and the form only reports list values through inputs.
  const bracketRows = Form.useWatch('commissionBrackets', { form, preserve: true }) || [];
  const [tierForm] = Form.useForm();
  const [tierModal, setTierModal] = useState(null);
  const tierFrom = Form.useWatch('minimumSalary', tierForm);

  const [categories, setCategories] = useState([]);
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [catName, setCatName] = useState('');
  const [editingCat, setEditingCat] = useState(null);
  const [catSaving, setCatSaving] = useState(false);
  const [autoTagging, setAutoTagging] = useState(false);
  const [badgeIcons, setBadgeIcons] = useState([]);
  const [cardTypes, setCardTypes] = useState([]);
  const cardTypeLabels = Object.fromEntries(cardTypes.map((t) => [t.key, t.label]));

  const fetchCardTypes = async () => {
    try {
      const { data } = await api.get('/card-types');
      setCardTypes(data);
    } catch {
      message.error('Failed to load card types');
    }
  };

  // A type was added / renamed / deleted from the Card Type dropdown. A delete already
  // removed it from saved cards; drop it from the open form too.
  const onCardTypesChanged = ({ type, key, updatedCards }) => {
    fetchCardTypes();
    if (type === 'delete') {
      const current = form.getFieldValue('cardTypes') || [];
      if (current.includes(key)) form.setFieldValue('cardTypes', current.filter((k) => k !== key));
    }
    if (updatedCards) load();
  };

  const fetchBadgeIcons = async () => {
    try {
      const { data } = await api.get('/badge-icons');
      setBadgeIcons(data);
    } catch {
      message.error('Failed to load badge emojis');
    }
  };

  // An emoji was added / edited / deleted from a badge dropdown. The backend already
  // changed the saved cards; mirror that in the open form and the cards table, so a
  // later save doesn't write the old emoji back.
  const onBadgeIconsChanged = ({ type, emoji, oldEmoji, updatedCards }) => {
    fetchBadgeIcons();
    const from = type === 'edit' ? oldEmoji : type === 'delete' ? emoji : null;
    const to = type === 'edit' ? emoji : '';
    if (from && from !== to) {
      const badges = form.getFieldValue('rewardBadges') || [];
      if (badges.some((b) => b?.icon === from)) {
        form.setFieldValue('rewardBadges', badges.map((b) => (b?.icon === from ? { ...b, icon: to } : b)));
      }
    }
    if (updatedCards) load();
  };

  const fetchCategories = async () => {
    try {
      const { data } = await api.get('/card-categories');
      setCategories(data);
    } catch {
      message.error('Failed to load categories');
    }
  };

  const autoTagCashback = async () => {
    setAutoTagging(true);
    try {
      const { data } = await api.post('/card-products/auto-tag-cashback');
      message.success(`Cashback category added to ${data.updated} card${data.updated !== 1 ? 's' : ''} (${data.total} total checked)`);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Auto-tag failed');
    } finally {
      setAutoTagging(false);
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const [cardsRes, banksRes, agenciesRes] = await Promise.all([
        api.get('/card-products'),
        api.get('/banks'),
        api.get('/agencies'),
      ]);
      setCards(cardsRes.data);
      setBanks(banksRes.data);
      setAgencies(agenciesRes.data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); fetchCategories(); fetchBadgeIcons(); fetchCardTypes(); }, []);

  const addCategory = async () => {
    if (!catName.trim()) return;
    setCatSaving(true);
    try {
      await api.post('/card-categories', { name: catName.trim() });
      message.success('Category added');
      setCatName('');
      fetchCategories();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    } finally {
      setCatSaving(false);
    }
  };

  const startEditCat = (cat) => {
    setEditingCat(cat);
    setCatName(cat.name);
  };

  const cancelEditCat = () => {
    setEditingCat(null);
    setCatName('');
  };

  const updateCategory = async () => {
    if (!catName.trim()) return;
    setCatSaving(true);
    try {
      await api.put(`/card-categories/${editingCat._id}`, { name: catName.trim() });
      message.success('Category updated');
      cancelEditCat();
      fetchCategories();
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed');
    } finally {
      setCatSaving(false);
    }
  };

  const deleteCategory = async (id) => {
    try {
      await api.delete(`/card-categories/${id}`);
      fetchCategories();
    } catch {
      message.error('Delete failed');
    }
  };

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ isActive: true, agentVisible: true, sendConsent: true, websiteVisible: true, commissionType: 'fixed' });
    setFileList([]);
    setBenefitsHtml('');
    setFeesHtml('');
    setKeyFeaturesHtml('');
    setAdditionalBenefitsHtml('');
    setOpen(true);
  };

  const openEdit = (c) => {
    setEditing(c);
    form.setFieldsValue({
      name: c.name,
      cardTypes: cardTypesOf(c),
      bank: c.bank?._id,
      agency: c.agency?._id,
      assignedAgencies: (c.assignedAgencies || []).map((a) => a?._id || a),
      isActive: c.isActive,
      agentVisible: c.agentVisible !== false,
      sendConsent: c.sendConsent !== false,
      websiteVisible: c.websiteVisible !== false,
      clawbackMonths: c.clawbackMonths || 0,
      clawbackDays: c.clawbackDays ?? 30,
      commissionType: isSalaryBased(c.commissionBrackets) ? 'salary_based' : 'fixed',
      commissionBrackets: isSalaryBased(c.commissionBrackets) ? sortTiers(c.commissionBrackets) : (c.commissionBrackets || []),
      cashbackCategories: (c.cashbackCategories || []).map((cat) => ({
        category: cat.category?._id || cat.category,
        rate: cat.rate ?? null,
      })),
      rewardBadges: (c.rewardBadges || []).map((b) => ({
        badgeOrder: b.badgeOrder ?? 1,
        icon: b.icon || '',
        valueType: b.valueType || 'text',
        percentValue: b.percentValue ?? null,
        labelOrText: b.labelOrText || '',
      })),
      rate: c.rate || '',
      feeTooltip: c.feeTooltip || '',
      rateTooltip: c.rateTooltip || '',
      salaryTooltip: c.salaryTooltip || '',
      transferTooltip: c.transferTooltip || '',
      salaryTransfer: c.salaryTransfer || '',
      feeNotes: c.feeNotes || [],
      redirectUrl: c.redirectUrl || '',
      redirectActive: c.redirectActive || false,
      referralVisible: c.referralVisible || false,
    });
    setBenefitsHtml(c.benefits || '');
    setFeesHtml(c.feesEligibility || '');
    setKeyFeaturesHtml(c.keyFeatures || '');
    setAdditionalBenefitsHtml(c.additionalBenefits || '');
    setFileList(
      c.cardImage
        ? [{ uid: '-1', name: c.cardImage, status: 'done', url: `${UPLOADS_BASE}/card-images/${c.cardImage}` }]
        : []
    );
    setOpen(true);
  };

  const onSubmit = async () => {
    const values = await form.validateFields();
    try {
      const fd = new FormData();
      fd.append('name', values.name);
      fd.append('cardTypes', JSON.stringify(values.cardTypes || []));
      fd.append('bank', values.bank);
      if (values.agency) fd.append('agency', values.agency);
      fd.append('assignedAgencies', JSON.stringify(values.assignedAgencies || []));
      fd.append('clawbackMonths', values.clawbackMonths || 0);
      fd.append('clawbackDays', values.clawbackDays || 0);
      // Stored list, not values.commissionBrackets — see bracketRows above.
      const storedBrackets = form.getFieldValue('commissionBrackets') || [];
      const brackets = values.commissionType === 'salary_based' ? sortTiers(storedBrackets) : storedBrackets;
      fd.append('commissionBrackets', JSON.stringify(brackets));
      fd.append('cashbackCategories', JSON.stringify(values.cashbackCategories || []));
      fd.append('rewardBadges', JSON.stringify(values.rewardBadges || []));
      fd.append('benefits', benefitsHtml);
      fd.append('feesEligibility', feesHtml);
      fd.append('keyFeatures', keyFeaturesHtml);
      fd.append('additionalBenefits', additionalBenefitsHtml);
      fd.append('isActive', values.isActive !== false ? 'true' : 'false');
      fd.append('agentVisible', values.agentVisible !== false ? 'true' : 'false');
      fd.append('sendConsent', values.sendConsent !== false ? 'true' : 'false');
      fd.append('websiteVisible', values.websiteVisible !== false ? 'true' : 'false');
      fd.append('rate', values.rate || '');
      fd.append('feeTooltip', values.feeTooltip || '');
      fd.append('rateTooltip', values.rateTooltip || '');
      fd.append('salaryTooltip', values.salaryTooltip || '');
      fd.append('transferTooltip', values.transferTooltip || '');
      fd.append('salaryTransfer', values.salaryTransfer || '');
      fd.append('feeNotes', JSON.stringify(values.feeNotes || []));
      fd.append('redirectUrl', values.redirectUrl || '');
      fd.append('redirectActive', values.redirectActive ? 'true' : 'false');
      fd.append('referralVisible', values.referralVisible ? 'true' : 'false');

      const newFile = fileList.find((f) => f.originFileObj);
      if (newFile) fd.append('cardImage', newFile.originFileObj);

      if (editing) {
        await api.put(`/card-products/${editing._id}`, fd);
        message.success('Card product updated');
      } else {
        await api.post('/card-products', fd);
        message.success('Card product created');
      }
      setOpen(false);
      load();
      fetchBadgeIcons(); // "used on N cards" counts
      fetchCardTypes();
    } catch (err) {
      message.error(err.response?.data?.message || 'Save failed');
    }
  };

  // Switching to Fixed keeps only the lowest tier (Cancel undoes it).
  const onCommissionTypeChange = (type) => {
    const rows = form.getFieldValue('commissionBrackets') || [];
    if (type === 'fixed' && rows.length > 1) {
      form.setFieldValue('commissionBrackets', onlyLowestTier(rows));
      message.info('Kept the lowest tier only. Save to apply, or Cancel to undo.');
    }
    form.setFields([{ name: 'commissionBrackets', errors: [] }]);
  };

  // Salary tiers are edited one at a time in their own popup (index null = new tier).
  const openTierModal = (index) => {
    tierForm.resetFields();
    tierForm.setFieldsValue(index == null ? { feeType: 'free' } : bracketRows[index]);
    setTierModal({ index });
  };

  const saveTier = async () => {
    try {
      const tier = await tierForm.validateFields();
      const rows = form.getFieldValue('commissionBrackets') || [];
      form.setFieldValue('commissionBrackets', withTier(rows, tierModal.index, tier));
      form.setFields([{ name: 'commissionBrackets', errors: [] }]);
      setTierModal(null);
    } catch { /* validation errors shown inline */ }
  };

  const removeTier = (index) => {
    const rows = form.getFieldValue('commissionBrackets') || [];
    form.setFieldValue('commissionBrackets', rows.filter((_, i) => i !== index));
  };

  const onDelete = async (id) => {
    try {
      await api.delete(`/card-products/${id}`);
      message.success('Card product deleted');
      load();
      fetchBadgeIcons();
      fetchCardTypes();
    } catch (err) {
      message.error(err.response?.data?.message || 'Delete failed');
    }
  };

  // Bulk on/off for Status / Agent Visible / Website Visible / Send Consent — same PUT the row switches use.
  const bulkUpdate = async (field, value) => {
    setBulkBusy(`${field}:${value}`);
    try {
      const results = await Promise.allSettled(
        selectedRowKeys.map((id) => {
          const fd = new FormData();
          fd.append(field, value ? 'true' : 'false');
          return api.put(`/card-products/${id}`, fd);
        })
      );
      const failed = results.filter((r) => r.status === 'rejected').length;
      const done = results.length - failed;
      if (done) message.success(`Updated ${done} product${done !== 1 ? 's' : ''}`);
      if (failed) message.error(`${failed} update${failed !== 1 ? 's' : ''} failed`);
      setSelectedRowKeys([]);
      load();
    } finally {
      setBulkBusy(null);
    }
  };

  const toggleActive = async (row) => {
    try {
      const fd = new FormData();
      fd.append('isActive', row.isActive ? 'false' : 'true');
      await api.put(`/card-products/${row._id}`, fd);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    }
  };

  const toggleAgentVisible = async (row) => {
    try {
      const fd = new FormData();
      fd.append('agentVisible', row.agentVisible !== false ? 'false' : 'true');
      await api.put(`/card-products/${row._id}`, fd);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    }
  };

  const toggleSendConsent = async (row) => {
    try {
      const fd = new FormData();
      fd.append('sendConsent', row.sendConsent !== false ? 'false' : 'true');
      await api.put(`/card-products/${row._id}`, fd);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    }
  };

  const toggleWebsiteVisible = async (row) => {
    try {
      const fd = new FormData();
      fd.append('websiteVisible', row.websiteVisible !== false ? 'false' : 'true');
      await api.put(`/card-products/${row._id}`, fd);
      load();
    } catch (err) {
      message.error(err.response?.data?.message || 'Update failed');
    }
  };

  const bankOptions = banks.map((b) => ({ value: b._id, label: b.name }));
  const agencyOptions = agencies.map((a) => ({ value: a._id, label: a.name || a.email }));

  const columns = [
    {
      title: 'Image',
      width: 70,
      render: (_, row) => row.cardImage
        ? <img src={`${UPLOADS_BASE}/card-images/${row.cardImage}`} alt="" onClick={() => openEdit(row)} style={{ width: 52, height: 34, objectFit: 'contain', borderRadius: 4, border: '1px solid #e2e8f0', cursor: 'pointer' }} />
        : <span style={{ color: '#cbd5e1', fontSize: 12 }}>—</span>,
    },
    { title: 'Card Name', dataIndex: 'name', render: (v, row) => <span onClick={() => openEdit(row)} style={{ fontWeight: 600, cursor: 'pointer' }}>{v}</span> },
    {
      title: 'Type',
      render: (_, row) => (
        <Space size={[0, 4]} wrap>
          {cardTypesOf(row).map((k) => (
            <Tag key={k} color={CARD_TYPE_COLORS[k] || 'default'}>{cardTypeLabel(cardTypeLabels, k)}</Tag>
          ))}
        </Space>
      ),
    },
    { title: 'Bank', render: (_, row) => row.bank?.name || '—' },
    { title: 'Rate', dataIndex: 'rate', render: (v) => v ? <Tag color="blue">{v}</Tag> : <span style={{ color: '#cbd5e1' }}>—</span> },
    { title: 'Agency', render: (_, row) => row.agency?.name || row.agency?.email || '—' },
    {
      title: 'Brackets',
      render: (_, row) => {
        const b = row.commissionBrackets || [];
        if (!b.length) return <Typography.Text type="secondary">—</Typography.Text>;
        const salaryBased = isSalaryBased(b);
        return (
          <Space direction="vertical" size={2}>
            {(salaryBased ? sortTiers(b) : b).map((br, i) => (
              <Typography.Text key={i} style={{ fontSize: 12 }}>
                {salaryBased
                  ? <span style={{ whiteSpace: 'nowrap' }}>{aedSymbol()}{tierRangeText(b, br.minimumSalary)}</span>
                  : <>≥ {aed(br.minimumSalary)}</>} → R: {aed(br.receivable)} / P: {aed(br.payable)}
                {br.feeType && <Tag color={feeTypeColors(br.feeType).tag} style={{ marginLeft: 4, fontSize: 10 }}>{feeTypeLabel(br.feeType)}</Tag>}
              </Typography.Text>
            ))}
          </Space>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'isActive',
      render: (v, row) => (
        <Switch
          checked={v}
          checkedChildren="Active"
          unCheckedChildren="Inactive"
          onChange={() => toggleActive(row)}
        />
      ),
    },
    {
      title: 'Agent Visible',
      dataIndex: 'agentVisible',
      render: (v, row) => (
        <Switch
          checked={v !== false}
          checkedChildren="Visible"
          unCheckedChildren="Hidden"
          onChange={() => toggleAgentVisible(row)}
        />
      ),
    },
    {
      title: 'Website Visible',
      dataIndex: 'websiteVisible',
      render: (v, row) => (
        <Switch
          checked={v !== false}
          checkedChildren="Visible"
          unCheckedChildren="Hidden"
          onChange={() => toggleWebsiteVisible(row)}
        />
      ),
    },
    {
      title: 'Send Consent',
      dataIndex: 'sendConsent',
      render: (v, row) => (
        <Switch
          checked={v !== false}
          checkedChildren="On"
          unCheckedChildren="Off"
          onChange={() => toggleSendConsent(row)}
        />
      ),
    },
    {
      title: 'Actions',
      width: 200,
      render: (_, row) => (
        <Space>
          <Button icon={<EditOutlined />} onClick={() => openEdit(row)}>Edit</Button>
          <Popconfirm title="Delete this card product?" onConfirm={() => onDelete(row._id)}>
            <Button danger icon={<DeleteOutlined />}>Delete</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>Card Products</h2>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button loading={autoTagging} onClick={autoTagCashback}>Auto-Tag Cashback</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>Add Card</Button>
        </div>
      </div>

      <div className="leads-filter-bar" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        <Input
          allowClear
          placeholder="Search card name..."
          prefix={<SearchOutlined />}
          value={cardSearch}
          onChange={(e) => setCardSearch(e.target.value)}
          style={{ width: 260, maxWidth: '100%', flexShrink: 1, borderRadius: 6 }}
        />
        <Select
          showSearch optionFilterProp="label"
          allowClear
          placeholder="All Banks"
          value={bankFilter}
          onChange={setBankFilter}
          options={banks.map((b) => ({ value: b._id, label: b.name }))}
          style={{ width: 180, maxWidth: '100%', flexShrink: 1, borderRadius: 6 }}
        />
        <Select
          showSearch optionFilterProp="label"
          allowClear
          placeholder="All Agencies"
          value={agencyFilter}
          onChange={setAgencyFilter}
          options={agencies.map((a) => ({ value: a._id, label: a.name }))}
          style={{ width: 180, maxWidth: '100%', flexShrink: 1 }}
        />
        <Select
          showSearch optionFilterProp="label"
          allowClear
          placeholder="All Categories"
          value={categoryFilter}
          onChange={setCategoryFilter}
          options={categories.map((c) => ({ value: c._id, label: c.name }))}
          style={{ width: 180, maxWidth: '100%', flexShrink: 1 }}
        />
      </div>
      <BulkToggleBar count={selectedRowKeys.length} busy={bulkBusy} onApply={bulkUpdate} onClear={() => setSelectedRowKeys([])} />
      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
        <Table
          size="small"
          rowKey="_id"
          rowSelection={{ selectedRowKeys, onChange: setSelectedRowKeys }}
          loading={loading}
          scroll={{ x: 'max-content' }}
          dataSource={cards.filter((c) => {
            if (cardSearch.trim() && !c.name.toLowerCase().includes(cardSearch.trim().toLowerCase())) return false;
            if (bankFilter && c.bank?._id !== bankFilter) return false;
            if (agencyFilter && c.agency?._id !== agencyFilter) return false;
            if (categoryFilter && !(c.cashbackCategories || []).some((cat) => {
              const id = cat.category?._id || cat.category;
              return String(id) === String(categoryFilter);
            })) return false;
            return true;
          })}
          columns={columns}
        />
      </div>

      <Modal
        title={editing ? 'Edit Card Product' : 'Add Card Product'}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={onSubmit}
        okText="Save"
        destroyOnClose
        width={720}
      >
        <Form form={form} layout="vertical">
          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item name="name" label="Card Name" rules={[{ required: true, message: 'Card name is required' }]}>
                <Input placeholder="e.g. Emirates NBD Signature Card" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="cardTypes"
                label="Card Type"
                tooltip="Pick one or more. The first one is the card's main type, used by the app and website. Add, rename or delete types inside the dropdown."
                rules={[{ required: true, type: 'array', min: 1, message: 'Pick at least one card type' }]}
              >
                <CardTypeSelect types={cardTypes} onListChange={onCardTypesChanged} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item name="bank" label="Bank" rules={[{ required: true, message: 'Bank is required' }]}>
                <Select
                  showSearch
                  options={bankOptions}
                  placeholder="Select bank"
                  filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="agency" label="Agency" rules={[{ required: true, message: 'Agency is required' }]}>
                <Select
                  showSearch
                  options={agencyOptions}
                  placeholder="Select agency"
                  filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
                />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="assignedAgencies"
            label="Assign to Agencies"
            tooltip="Leave empty to keep this product visible to every agency (default). Pick specific agencies to restrict it to only them."
          >
            <Select
              mode="multiple"
              allowClear
              showSearch
              placeholder="All agencies (default) — pick to restrict"
              options={agencyOptions}
              filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
            />
          </Form.Item>

          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item label="Card Image">
                <Upload
                  listType="picture-card"
                  fileList={fileList}
                  beforeUpload={(file) => {
                    setFileList([{ uid: file.uid, name: file.name, status: 'done', originFileObj: file }]);
                    return false;
                  }}
                  onRemove={() => { setFileList([]); return false; }}
                  accept=".jpg,.jpeg,.png,.webp"
                  maxCount={1}
                >
                  {fileList.length === 0 && (
                    <div>
                      <UploadOutlined />
                      <div style={{ marginTop: 8, fontSize: 12 }}>Upload</div>
                    </div>
                  )}
                </Upload>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  JPG, PNG, or WebP — max 10 MB
                </Typography.Text>
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="clawbackDays"
                label="Clawback Period (days)"
                tooltip="Number of days the agent's hold % is retained before admin can release it. Set 0 for no clawback."
                initialValue={30}
              >
                <InputNumber min={0} max={1095} style={{ width: '100%' }} placeholder="e.g. 30" />
              </Form.Item>
            </Col>
          </Row>

          <Divider orientation="left" style={{ fontSize: 13 }}>Commission Brackets</Divider>
          <Form.Item
            name="commissionType"
            label="Commission Type"
            tooltip="Fixed: one commission for every client. Salary-based: different commission per salary range — the client's salary on the lead picks the tier."
            initialValue="fixed"
            style={{ marginBottom: 8 }}
          >
            <Select style={{ width: 220 }} onChange={onCommissionTypeChange} options={[
              { value: 'fixed', label: 'Fixed' },
              { value: 'salary_based', label: 'Salary-based' },
            ]} />
          </Form.Item>
          <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12, fontSize: 12 }}>
            {commissionType === 'salary_based'
              ? "One line per salary range. Add or edit a tier to set its commission — the range end fills itself from the next tier. A client salary below the lowest tier can't be submitted for this card."
              : 'Receivable = gross commission from bank (AED). Payable = agent commission (AED). Highest eligible bracket applies.'}
          </Typography.Text>

          <Form.List
            name="commissionBrackets"
            rules={[{
              validator: async (_, rows) => {
                if (form.getFieldValue('commissionType') !== 'salary_based') return;
                if (!rows || rows.length < 2) throw new Error('Salary-based cards need at least 2 tiers');
                const froms = rows.map((r) => r?.minimumSalary).filter((v) => v != null);
                if (new Set(froms).size !== froms.length) throw new Error("Two tiers can't start at the same salary");
              },
            }]}
          >
            {(fields, { add, remove }, { errors }) => commissionType === 'salary_based' ? (
              <>
                <Table
                  size="small"
                  pagination={false}
                  rowKey="_idx"
                  dataSource={bracketRows.map((r, i) => ({ ...r, _idx: i }))}
                  locale={{ emptyText: 'No tiers yet — add at least 2' }}
                  style={{ marginBottom: 8 }}
                  columns={[
                    { title: 'Salary (AED)', render: (_, r) => <span style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{aedSymbol()}{tierRangeText(bracketRows, r.minimumSalary)}</span> },
                    { title: 'Receivable', render: (_, r) => aed(r.receivable) },
                    { title: 'Payable', render: (_, r) => aed(r.payable) },
                    { title: 'SA Differ', render: (_, r) => aed(r.agencyOverride) },
                    {
                      title: 'Card Fee',
                      render: (_, r) => (
                        <>
                          {r.feeType && <Tag color={feeTypeColors(r.feeType).tag} style={{ fontSize: 10 }}>{feeTypeLabel(r.feeType)}</Tag>}
                          {r.annualFeeAmount != null && <span style={{ fontSize: 11, color: '#64748b' }}>{aed(r.annualFeeAmount)}</span>}
                        </>
                      ),
                    },
                    {
                      title: '',
                      align: 'right',
                      render: (_, r) => (
                        <Space size={4}>
                          <Button size="small" icon={<EditOutlined />} onClick={() => openTierModal(r._idx)} />
                          <Button size="small" danger icon={<DeleteOutlined />} onClick={() => removeTier(r._idx)} />
                        </Space>
                      ),
                    },
                  ]}
                />
                <Button type="dashed" onClick={() => openTierModal(null)} icon={<PlusOutlined />} block>
                  Add Salary Tier
                </Button>
                <Form.ErrorList errors={errors} />
              </>
            ) : (
              <>
                {fields.map(({ key, name, ...restField }) => (
                  <Space key={key} align="baseline" style={{ display: 'flex', marginBottom: 8 }} wrap>
                    <Form.Item
                      {...restField}
                      name={[name, 'minimumSalary']}
                      label="Min Salary (AED)"
                      rules={[{ required: true, message: 'Required' }]}
                      style={{ marginBottom: 0 }}
                    >
                      <InputNumber min={0} step={500} placeholder="5000" style={{ width: 130 }} />
                    </Form.Item>
                    <Form.Item
                      {...restField}
                      name={[name, 'receivable']}
                      label="Receivable (AED)"
                      tooltip="Total commission MySilah earns from the bank for this deal. Everything else (Payable, SA Differ) is paid out of this amount."
                      rules={[{ required: true, message: 'Required' }]}
                      style={{ marginBottom: 0 }}
                    >
                      <InputNumber min={0} step={50} placeholder="800" style={{ width: 130 }} />
                    </Form.Item>
                    <Form.Item
                      {...restField}
                      name={[name, 'payable']}
                      label="Payable (AED)"
                      tooltip="Agent's share — paid to whoever submitted the lead (the agent, or the agency itself if it submitted directly)."
                      rules={[{ required: true, message: 'Required' }]}
                      style={{ marginBottom: 0 }}
                    >
                      <InputNumber min={0} step={50} placeholder="500" style={{ width: 130 }} />
                    </Form.Item>
                    <Form.Item
                      {...restField}
                      name={[name, 'agencyOverride']}
                      label="SA Differ (AED)"
                      tooltip="Extra AED paid to the super agent (or tagging agency) of the submitting agent, on top of the agent's own Payable commission, when this lead disburses. 0 = no override."
                      style={{ marginBottom: 0 }}
                    >
                      <InputNumber min={0} step={10} placeholder="50" style={{ width: 150 }} />
                    </Form.Item>
                    <Form.Item
                      {...restField}
                      name={[name, 'feeType']}
                      label="Card Fee"
                      initialValue="free"
                      style={{ marginBottom: 0 }}
                    >
                      <Select style={{ width: 130 }} options={[
                        { value: 'free', label: 'Free' },
                        { value: 'paid', label: 'Paid' },
                        { value: 'free_tnc', label: 'Free*(T&C)' },
                        { value: 'first_year_free', label: 'First year Free*' },
                      ]} />
                    </Form.Item>
                    <Form.Item
                      {...restField}
                      name={[name, 'annualFeeAmount']}
                      label="Annual Fee (AED)"
                      style={{ marginBottom: 0 }}
                    >
                      <InputNumber min={0} step={50} placeholder="e.g. 315" style={{ width: 130 }} />
                    </Form.Item>
                    <MinusCircleOutlined
                      onClick={() => remove(name)}
                      style={{ color: '#ff4d4f', marginTop: 28, cursor: 'pointer' }}
                    />
                  </Space>
                ))}
                {fields.length === 0 && (
                  <Button type="dashed" onClick={() => add()} icon={<PlusOutlined />} block>
                    Add Bracket
                  </Button>
                )}
                <Form.ErrorList errors={errors} />
              </>
            )}
          </Form.List>

          <Divider orientation="left" style={{ fontSize: 13 }}>Cashback Categories</Divider>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            <Typography.Text type="secondary" style={{ fontSize: 12, maxWidth: 420 }}>
              Add spend categories and their cashback % rate for this card.
            </Typography.Text>
            <Button size="small" icon={<SettingOutlined />} onClick={() => setCatModalOpen(true)}>
              Manage Categories
            </Button>
          </div>

          <Form.List name="cashbackCategories">
            {(fields, { add, remove }) => (
              <>
                {fields.map(({ key, name }) => (
                  <Space key={key} align="baseline" style={{ display: 'flex', marginBottom: 8 }} wrap>
                    <Form.Item
                      name={[name, 'category']}
                      rules={[{ required: true, message: 'Select category' }]}
                      style={{ marginBottom: 0 }}
                    >
                      <Select
                        showSearch optionFilterProp="label"
                        style={{ width: 200 }}
                        placeholder="Category"
                        options={categories.map((c) => ({ value: c._id, label: c.name }))}
                      />
                    </Form.Item>
                    <Form.Item name={[name, 'rate']} style={{ marginBottom: 0 }}>
                      <InputNumber
                        min={0} max={100} step={0.5}
                        placeholder="Rate"
                        addonAfter="%"
                        style={{ width: 130 }}
                      />
                    </Form.Item>
                    <MinusCircleOutlined
                      onClick={() => remove(name)}
                      style={{ color: '#ff4d4f', cursor: 'pointer' }}
                    />
                  </Space>
                ))}
                <Button type="dashed" onClick={() => add()} icon={<PlusOutlined />} block>
                  Add Category
                </Button>
              </>
            )}
          </Form.List>

          <Divider orientation="left" style={{ fontSize: 13 }}>Reward Badges</Divider>
          <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 12 }}>
            Up to 3 highlight badges shown on the card. Pick an emoji (add, edit or delete emojis inside its dropdown), choose percent or text type.
          </Typography.Text>

          <Form.List name="rewardBadges">
            {(fields, { add, remove }) => (
              <>
                {fields.map(({ key, name }) => (
                  <Space key={key} align="baseline" style={{ display: 'flex', marginBottom: 8 }} wrap>
                    <Form.Item name={[name, 'icon']} style={{ marginBottom: 0 }}>
                      <BadgeIconSelect icons={badgeIcons} onListChange={onBadgeIconsChanged} />
                    </Form.Item>
                    <Form.Item
                      name={[name, 'valueType']}
                      initialValue="text"
                      style={{ marginBottom: 0 }}
                    >
                      <Select style={{ width: 100 }} options={[
                        { value: 'text', label: 'Text' },
                        { value: 'percent', label: 'Percent' },
                      ]} />
                    </Form.Item>
                    <Form.Item
                      noStyle
                      shouldUpdate={(prev, cur) =>
                        prev.rewardBadges?.[name]?.valueType !== cur.rewardBadges?.[name]?.valueType
                      }
                    >
                      {({ getFieldValue }) =>
                        getFieldValue(['rewardBadges', name, 'valueType']) === 'percent' ? (
                          <Form.Item name={[name, 'percentValue']} style={{ marginBottom: 0 }}>
                            <InputNumber min={0} max={100} step={0.5} placeholder="%" addonAfter="%" style={{ width: 110 }} />
                          </Form.Item>
                        ) : null
                      }
                    </Form.Item>
                    <Form.Item
                      name={[name, 'labelOrText']}
                      rules={[{ required: true, message: 'Label required' }]}
                      style={{ marginBottom: 0 }}
                    >
                      <Input placeholder="e.g. Non-AED Spend" style={{ width: 220 }} />
                    </Form.Item>
                    <MinusCircleOutlined
                      onClick={() => remove(name)}
                      style={{ color: '#ff4d4f', cursor: 'pointer' }}
                    />
                  </Space>
                ))}
                <Button
                  type="dashed"
                  onClick={() => add({ badgeOrder: fields.length + 1, icon: '', valueType: 'text', percentValue: null, labelOrText: '' })}
                  icon={<PlusOutlined />}
                  block
                  disabled={fields.length >= 3}
                >
                  Add Badge {fields.length >= 3 ? '(max 3)' : ''}
                </Button>
              </>
            )}
          </Form.List>

          <Divider orientation="left" style={{ fontSize: 13 }}>Rate & Redirect</Divider>
          <Row gutter={16}>
            <Col xs={24} sm={12} md={4}>
              <Form.Item name="rate" label="Interest Rate">
                <Input placeholder="e.g. 3.99%/mo" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12} md={11}>
              <Form.Item
                name="redirectUrl"
                label="Redirect URL after submission"
                tooltip="Write {LEAD_NUMBER} anywhere in the link (e.g. utm_term={LEAD_NUMBER}). When a client is redirected it's replaced with their lead number, like LD-944913-0005, so the partner can match the client to our lead."
              >
                <Input placeholder="https://app.mysilah.ae/apply/..." />
              </Form.Item>
            </Col>
            <Col xs={12} md={5}>
              <Form.Item name="redirectActive" label="Redirect Active" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
            <Col xs={12} md={4}>
              <Form.Item name="isActive" label="Product Active" valuePropName="checked">
                <Switch checkedChildren="Active" unCheckedChildren="Inactive" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            
             <Col xs={12} md={6}>
              <Form.Item name="agentVisible" label="Visible in Agent Panel" valuePropName="checked">
                <Switch checkedChildren="Visible" unCheckedChildren="Hidden" />
              </Form.Item>
            </Col>
            <Col xs={12} md={6}>
              <Form.Item name="websiteVisible" label="Visible in Website" valuePropName="checked">
                <Switch checkedChildren="Visible" unCheckedChildren="Hidden" />
              </Form.Item>
            </Col>
            <Col xs={12} md={6}>
              <Form.Item
                name="sendConsent"
                label="Send Consent Message"
                valuePropName="checked"
                tooltip="Whether submitting a lead for this product sends the WhatsApp consent message to the customer."
              >
                <Switch checkedChildren="On" unCheckedChildren="Off" />
              </Form.Item>
            </Col>
            <Col xs={12} md={6}>
              <Form.Item
                name="referralVisible"
                label="Show on Referral Form"
                valuePropName="checked"
                tooltip="Whether this product is a pickable option on the public /ref/:code referral partner form. Independent from Redirect Active."
              >
                <Switch checkedChildren="Shown" unCheckedChildren="Hidden" />
              </Form.Item>
            </Col>
          </Row>


          <Divider orientation="left" style={{ fontSize: 13 }}>Website: Fees Charges & Eligibility</Divider>
          <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12, fontSize: 12 }}>
            Annual Fee, Rate and Minimum Salary come from Card Fee, Interest Rate and Commission Brackets above.
          </Typography.Text>
          <Form.Item name="salaryTransfer" label="Salary Transfer" initialValue="">
            <Select style={{ width: 220 }} options={[
              { value: '', label: 'Not specified' },
              { value: 'required', label: 'Required' },
              { value: 'not_required', label: 'Not required' },
            ]} />
          </Form.Item>
          <Typography.Text strong style={{ display: 'block', fontSize: 13 }}>More Details</Typography.Text>
          <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 8, fontSize: 12 }}>
            Shown on the website card under View details → Fees Charges & Eligibility, as bullet points below the Annual Fee, Rate, Minimum Salary and Salary Transfer boxes. Text before the first colon shows in bold.
          </Typography.Text>
          <Form.List name="feeNotes">
            {(fields, { add, remove }) => (
              <>
                {fields.map(({ key, name, ...restField }) => (
                  <div key={key} style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginBottom: 8 }}>
                    <Form.Item {...restField} name={name} rules={[{ required: true, whitespace: true, message: 'Required' }]} style={{ flex: 1, marginBottom: 0 }}>
                      <Input placeholder="e.g. Annual fee conditions: Year one free, then AED 100 annually" />
                    </Form.Item>
                    <MinusCircleOutlined onClick={() => remove(name)} style={{ color: '#ff4d4f', cursor: 'pointer' }} />
                  </div>
                ))}
                <Button type="dashed" onClick={() => add()} icon={<PlusOutlined />} block style={{ marginBottom: 16 }}>
                  Add Detail
                </Button>
              </>
            )}
          </Form.List>
          <Typography.Text strong style={{ display: 'block', fontSize: 13 }}>Tooltips</Typography.Text>
          <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12, fontSize: 12 }}>
            Text shown when a visitor hovers the ⓘ next to each field on the website card. Leave empty to show the default text.
          </Typography.Text>
          <Row gutter={16}>
            {WEBSITE_TOOLTIPS.map((t) => (
              <Col xs={24} sm={12} key={t.name}>
                <Form.Item name={t.name} label={t.label}>
                  <Input.TextArea rows={2} maxLength={300} showCount placeholder={t.placeholder} />
                </Form.Item>
              </Col>
            ))}
          </Row>

          <Divider orientation="left" style={{ fontSize: 13 }}>Product Content</Divider>
          <Tabs
            items={[
              {
                key: 'fees',
                label: 'Fees & Eligibility',
                children: (
                  <>
                    <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 8, fontSize: 12 }}>
                      Visible to agents only — not shown on the website.
                    </Typography.Text>
                    <QuillEditor
                      value={feesHtml}
                      onChange={setFeesHtml}
                      style={{ height: 302 }}
                      options={CARD_EDITOR_OPTIONS}
                      linkDialog
                    />
                  </>
                ),
              },
              {
                key: 'keyFeatures',
                label: 'Key Features',
                children: (
                  <QuillEditor
                    value={keyFeaturesHtml}
                    onChange={setKeyFeaturesHtml}
                    style={{ height: 302 }}
                    options={CARD_EDITOR_OPTIONS}
                    linkDialog
                  />
                ),
              },
              {
                key: 'benefits',
                label: 'Product Reward Program',
                children: (
                  <QuillEditor
                    value={benefitsHtml}
                    onChange={setBenefitsHtml}
                    style={{ height: 302 }}
                    options={CARD_EDITOR_OPTIONS}
                    linkDialog
                  />
                ),
              },
              {
                key: 'additionalBenefits',
                label: 'Additional Benefits',
                children: (
                  <QuillEditor
                    value={additionalBenefitsHtml}
                    onChange={setAdditionalBenefitsHtml}
                    style={{ height: 302 }}
                    options={CARD_EDITOR_OPTIONS}
                    linkDialog
                  />
                ),
              },
            ]}
          />
        </Form>
      </Modal>

      <Modal
        title={tierModal?.index == null ? 'Add Salary Tier' : 'Edit Salary Tier'}
        open={!!tierModal}
        onCancel={() => setTierModal(null)}
        onOk={saveTier}
        okText="Save Tier"
        destroyOnClose
        width={460}
      >
        <Form form={tierForm} layout="vertical">
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="minimumSalary"
                label="Salary From (AED)"
                rules={[{ required: true, message: 'Required' }, {
                  validator: async (_, v) => {
                    if (v != null && bracketRows.some((r, i) => i !== tierModal?.index && r?.minimumSalary === v)) {
                      throw new Error('Another tier already starts at this salary');
                    }
                  },
                }]}
              >
                <InputNumber min={0} step={500} placeholder="e.g. 8000" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item label="Salary To (AED)" tooltip="Fills itself: one less than the next tier's From. The top tier has no limit.">
                {(() => {
                  const others = bracketRows.filter((_, i) => i !== tierModal?.index);
                  const to = tierUpperSalary(others, tierFrom);
                  return <Input disabled value={tierFrom == null ? '' : to == null ? 'and above' : to.toLocaleString()} />;
                })()}
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="receivable"
                label="Receivable (AED)"
                tooltip="Total commission MySilah earns from the bank for this deal. Everything else (Payable, SA Differ) is paid out of this amount."
                rules={[{ required: true, message: 'Required' }]}
              >
                <InputNumber min={0} step={50} placeholder="800" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="payable"
                label="Payable (AED)"
                tooltip="Agent's share — paid to whoever submitted the lead (the agent, or the agency itself if it submitted directly)."
                rules={[{ required: true, message: 'Required' }]}
              >
                <InputNumber min={0} step={50} placeholder="500" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="agencyOverride"
                label="SA Differ (AED)"
                tooltip="Extra AED paid to the super agent (or tagging agency) of the submitting agent, on top of the agent's own Payable commission, when this lead disburses. 0 = no override."
              >
                <InputNumber min={0} step={10} placeholder="50" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="feeType" label="Card Fee">
                <Select options={[
                  { value: 'free', label: 'Free' },
                  { value: 'paid', label: 'Paid' },
                  { value: 'free_tnc', label: 'Free*(T&C)' },
                  { value: 'first_year_free', label: 'First year Free*' },
                ]} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="annualFeeAmount" label="Annual Fee (AED)" style={{ marginBottom: 0 }}>
                <InputNumber min={0} step={50} placeholder="e.g. 315" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Modal>

      <Modal
        title="Manage Categories"
        open={catModalOpen}
        onCancel={() => { setCatModalOpen(false); cancelEditCat(); }}
        footer={null}
        width={420}
      >
        <div style={{ display: 'flex', gap: 8, marginBottom: 16, alignItems: 'center', flexWrap: 'wrap' }}>
          <Input
            placeholder="Category name"
            value={catName}
            onChange={(e) => setCatName(e.target.value)}
            onPressEnter={editingCat ? updateCategory : addCategory}
            style={{ flex: 1, minWidth: 160 }}
          />
          {editingCat ? (
            <Space size={4}>
              <Button type="primary" icon={<CheckOutlined />} onClick={updateCategory} loading={catSaving}>Save</Button>
              <Button icon={<CloseOutlined />} onClick={cancelEditCat}>Cancel</Button>
            </Space>
          ) : (
            <Button type="primary" icon={<PlusOutlined />} onClick={addCategory} loading={catSaving}>Add</Button>
          )}
        </div>

        {categories.length === 0 && (
          <Typography.Text type="secondary" style={{ display: 'block', textAlign: 'center', padding: '20px 0' }}>
            No categories yet. Add one above.
          </Typography.Text>
        )}
        {categories.map((cat) => (
          <div
            key={cat._id}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #f1f5f9' }}
          >
            <span style={{ fontWeight: 500 }}>{cat.name}</span>
            <Space size={4}>
              <Button size="small" icon={<EditOutlined />} type="text" onClick={() => startEditCat(cat)} />
              <Popconfirm title="Delete this category?" onConfirm={() => deleteCategory(cat._id)} okText="Delete" okButtonProps={{ danger: true }}>
                <Button size="small" danger icon={<DeleteOutlined />} type="text" />
              </Popconfirm>
            </Space>
          </div>
        ))}
      </Modal>
    </>
  );
}

export default CardProducts;
