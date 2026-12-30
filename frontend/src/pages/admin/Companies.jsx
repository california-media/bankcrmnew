import { useEffect, useState } from 'react';
import { Table, Button, Input, Space, Popconfirm, Alert, Upload, Typography, Modal, Form, Row, Col, Tag, Checkbox, message } from 'antd';
import { UploadOutlined, DownloadOutlined, DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import * as XLSX from 'xlsx';
import api from '../../api/client';

const MAX_FILE_ROWS = 500000;
// Big files go up in batches: at most 5,000 rows and ~2 MB per request (server allows 5 MB).
const BATCH_ROWS = 5000;
const BATCH_CHARS = 2000000;
const PAGE_SIZES = [50, 100, 250, 500, 1000];
const DELETE_CHUNK = 5000;
const BULK_FIELDS = [
  { key: 'category', label: 'Category', max: 60, placeholder: 'e.g. Cat A' },
  { key: 'bankName', label: 'Bank name', max: 80, placeholder: 'e.g. ADCB' },
  { key: 'notes', label: 'Notes', max: 1000, placeholder: 'Notes', area: true },
];
const errMsg = (err, fallback) => err.response?.data?.message || fallback;
const cardStyle = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 20, marginBottom: 16 };

// Columns Company, Bank name, Category, Notes. A header row is matched by
// name; without one, the first four columns are read in that order.
const rowsFromFile = async (file) => {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return [];
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
  if (!grid.length) return [];
  const head = grid[0].map((h) => String(h).trim().toLowerCase());
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const nameCol = col('company', 'company name', 'companies', 'name');
  const hasHeader = nameCol !== -1;
  const cols = hasHeader ? [nameCol, col('bank name', 'bank'), col('category'), col('notes', 'note')] : [0, 1, 2, 3];
  const cell = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  return grid.slice(hasHeader ? 1 : 0)
    .map((r) => ({ name: cell(r, cols[0]), bankName: cell(r, cols[1]), category: cell(r, cols[2]), notes: cell(r, cols[3]) }))
    .filter((r) => r.name);
};

const downloadSample = () => {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Company', 'Bank name', 'Category', 'Notes'],
    ['Emirates NBD', 'ADCB', 'Cat A', ''],
    ['Etisalat by e&', 'Emirates NBD', 'Cat A', ''],
    ['Dubai Holding', '', '', ''],
    ['Emirates Airline', 'Mashreq', 'Cat B', 'Check with CPV before submitting'],
  ]);
  sheet['!cols'] = [{ wch: 32 }, { wch: 24 }, { wch: 18 }, { wch: 40 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'Companies');
  XLSX.writeFile(wb, 'companies-sample.xlsx');
};

const detailsOf = (v) => ({ category: v.category || '', bankName: v.bankName || '', notes: v.notes || '' });
const num = (n) => (n || 0).toLocaleString();
const resultText = (r) => `Added ${num(r.added)} · updated ${num(r.updated)} · ${num(r.duplicates)} already in the list · ${num(r.invalid)} invalid`;

const toBatches = (list) => {
  const batches = [];
  let batch = [];
  let chars = 0;
  for (const row of list) {
    const size = 60 + row.name.length + row.bankName.length + row.category.length + row.notes.length;
    if (batch.length && (batch.length >= BATCH_ROWS || chars + size > BATCH_CHARS)) { batches.push(batch); batch = []; chars = 0; }
    batch.push(row);
    chars += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
};

export default function Companies() {
  const [addForm] = Form.useForm();
  const [editForm] = Form.useForm();
  const [fileRows, setFileRows] = useState(null);
  const [fileName, setFileName] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [progress, setProgress] = useState(null);

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0]);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState([]);
  const [deleting, setDeleting] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  // Bulk edit: null when closed, else { on: { field: bool }, values: { field: text } }
  const [bulk, setBulk] = useState(null);
  const [bulkSaving, setBulkSaving] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  const load = () => setReloadKey((k) => k + 1);

  useEffect(() => {
    let cancelled = false;
    api.get('/admin/companies', { params: { q: search, page, limit: pageSize } })
      .then((res) => {
        if (cancelled) return;
        setRows(res.data.items || []);
        setTotal(res.data.total || 0);
      })
      .catch((err) => { if (!cancelled) message.error(errMsg(err, 'Failed to load companies')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [search, page, pageSize, reloadKey]);

  const sendRows = async (list) => {
    setError('');
    setResult(null);
    if (!list.length) return false;
    if (list.length > MAX_FILE_ROWS) { setError(`At most ${num(MAX_FILE_ROWS)} rows per file`); return false; }
    setAdding(true);
    const sum = { added: 0, updated: 0, duplicates: 0, invalid: 0 };
    let done = 0;
    try {
      for (const batch of toBatches(list)) {
        if (list.length > BATCH_ROWS) setProgress({ done, total: list.length });
        const res = await api.post('/admin/companies/bulk', { rows: batch });
        for (const k of Object.keys(sum)) sum[k] += res.data[k] || 0;
        done += batch.length;
      }
      setResult(sum);
      return true;
    } catch (err) {
      const msg = errMsg(err, 'Failed to add companies');
      setError(done ? `Stopped after ${num(done)} of ${num(list.length)} rows: ${msg}. Upload the same file again to finish; rows already added are skipped.` : msg);
      if (done) setResult(sum);
      return false;
    } finally {
      setAdding(false);
      setProgress(null);
      if (page !== 1) setPage(1); else load();
    }
  };

  const addOne = async () => {
    const values = await addForm.validateFields();
    if (await sendRows([{ name: values.name, ...detailsOf(values) }])) addForm.resetFields();
  };

  const onFile = async (file) => {
    setError('');
    setResult(null);
    try {
      setFileRows(await rowsFromFile(file));
      setFileName(file.name);
    } catch {
      setFileRows(null);
      setFileName('');
      setError('Could not read the file');
    }
    return false;
  };

  const addFile = async () => {
    if (await sendRows(fileRows || [])) { setFileRows(null); setFileName(''); }
  };

  const openEdit = (r) => {
    setEditing(r);
    editForm.setFieldsValue({ name: r.name, ...detailsOf(r) });
  };

  const saveEdit = async () => {
    const values = await editForm.validateFields();
    setSaving(true);
    try {
      await api.put(`/admin/companies/${editing._id}`, { name: values.name, ...detailsOf(values) });
      message.success('Company updated');
      setEditing(null);
      load();
    } catch (err) {
      message.error(errMsg(err, 'Failed to update company'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r) => {
    try {
      await api.delete(`/admin/companies/${r._id}`);
      message.success('Deleted');
      setSelected((keys) => keys.filter((k) => k !== r._id));
      if (rows.length === 1 && page > 1) setPage(page - 1); else load();
    } catch (err) {
      message.error(errMsg(err, 'Failed to delete'));
    }
  };

  const selectAll = async () => {
    setSelectingAll(true);
    try {
      const res = await api.get('/admin/companies/ids', { params: { q: search } });
      setSelected(res.data.ids || []);
    } catch (err) {
      message.error(errMsg(err, 'Failed to select all'));
    } finally {
      setSelectingAll(false);
    }
  };

  const saveBulk = async () => {
    const set = {};
    for (const f of BULK_FIELDS) if (bulk.on[f.key]) set[f.key] = (bulk.values[f.key] || '').trim();
    if (!Object.keys(set).length) { message.warning('Tick at least one field to change'); return; }
    setBulkSaving(true);
    let updated = 0;
    let skipped = 0;
    try {
      for (let i = 0; i < selected.length; i += DELETE_CHUNK) {
        const res = await api.post('/admin/companies/bulk-update', { ids: selected.slice(i, i + DELETE_CHUNK), set });
        updated += res.data.updated || 0;
        skipped += res.data.skipped || 0;
      }
      message.success(`Updated ${num(updated)} ${updated === 1 ? 'company' : 'companies'}`);
      if (skipped) message.warning(`${num(skipped)} not changed: that company is already listed for this bank`, 6);
      setBulk(null);
      setSelected([]);
    } catch (err) {
      message.error(errMsg(err, 'Failed to update'));
    } finally {
      setBulkSaving(false);
      load();
    }
  };

  const removeSelected = async () => {
    setDeleting(true);
    let deleted = 0;
    try {
      for (let i = 0; i < selected.length; i += DELETE_CHUNK) {
        const res = await api.post('/admin/companies/bulk-delete', { ids: selected.slice(i, i + DELETE_CHUNK) });
        deleted += res.data.deleted || 0;
      }
      message.success(`Deleted ${deleted.toLocaleString()} ${deleted === 1 ? 'company' : 'companies'}`);
      setSelected([]);
    } catch (err) {
      message.error(errMsg(err, 'Failed to delete'));
      if (deleted) setSelected([]);
    } finally {
      setDeleting(false);
      const lastPage = Math.max(Math.ceil((total - deleted) / pageSize), 1);
      if (page > lastPage) setPage(lastPage); else load();
    }
  };

  const columns = [
    {
      title: 'Company',
      render: (_, r) => <span onClick={() => openEdit(r)} style={{ cursor: 'pointer', fontWeight: 500 }}>{r.name}</span>,
    },
    {
      title: 'Category',
      width: 160,
      render: (_, r) => (r.category ? <Tag color="purple">{r.category}</Tag> : <Typography.Text type="secondary">—</Typography.Text>),
    },
    {
      title: 'Bank name',
      width: 180,
      render: (_, r) => r.bankName || <Typography.Text type="secondary">—</Typography.Text>,
    },
    {
      title: 'Notes',
      render: (_, r) => (r.notes
        ? <Typography.Paragraph ellipsis={{ rows: 2, tooltip: r.notes }} style={{ margin: 0, fontSize: 13 }}>{r.notes}</Typography.Paragraph>
        : <Typography.Text type="secondary">—</Typography.Text>),
    },
    {
      title: '',
      width: 100,
      render: (_, r) => (
        <Space>
          <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(r)} />
          <Popconfirm title={`Delete "${r.name}"?`} okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => remove(r)}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div>
      <Typography.Title level={4} style={{ marginTop: 0 }}>Companies</Typography.Title>
      <Typography.Paragraph type="secondary">
        Companies agents and clients can pick from when entering a lead&apos;s company. They can still type any other name; that is saved on the lead only.
        Category, bank name and notes are shown to admins and agencies only, never to agents or clients.
      </Typography.Paragraph>

      <div style={cardStyle}>
        <Typography.Text strong>Add a company</Typography.Text>
        <Form form={addForm} layout="vertical" style={{ marginTop: 12 }} onFinish={addOne}>
          <Row gutter={12}>
            <Col xs={24} md={7}>
              <Form.Item name="name" label="Company name" rules={[{ required: true, message: 'Company name is required' }, { min: 2, max: 200, message: '2–200 characters' }]}>
                <Input placeholder="e.g. Emirates NBD" maxLength={200} />
              </Form.Item>
            </Col>
            <Col xs={24} md={5}>
              <Form.Item name="category" label="Category">
                <Input placeholder="e.g. Cat A" maxLength={60} />
              </Form.Item>
            </Col>
            <Col xs={24} md={5}>
              <Form.Item name="bankName" label="Bank name">
                <Input placeholder="e.g. ADCB" maxLength={80} />
              </Form.Item>
            </Col>
            <Col xs={24} md={7}>
              <Form.Item name="notes" label="Notes">
                <Input placeholder="Optional" maxLength={1000} />
              </Form.Item>
            </Col>
          </Row>
          <Button type="primary" icon={<PlusOutlined />} loading={adding && !fileRows} htmlType="submit">Add company</Button>
        </Form>

        <div style={{ borderTop: '1px solid #f1f5f9', margin: '20px 0 16px' }} />

        <Typography.Text strong>Or upload a file</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '4px 0 8px' }}>
          Columns: Company, Bank name, Category, Notes (header row optional). Companies already in the list get the category, bank name and notes from the file; empty cells keep what is saved.
        </Typography.Paragraph>
        <Space wrap>
          <Upload accept=".xlsx,.xls,.csv" maxCount={1} showUploadList={false} beforeUpload={onFile}>
            <Button icon={<UploadOutlined />}>Upload .xlsx / .csv</Button>
          </Upload>
          <Button icon={<DownloadOutlined />} onClick={downloadSample}>Download sample file</Button>
          {fileRows && (
            <>
              <Typography.Text type="secondary">{fileName} · {fileRows.length.toLocaleString()} {fileRows.length === 1 ? 'company' : 'companies'}</Typography.Text>
              <Button type="primary" loading={adding} disabled={!fileRows.length} onClick={addFile}>
                {progress ? `Uploading ${num(progress.done)} / ${num(progress.total)}` : 'Add from file'}
              </Button>
              <Button type="link" size="small" disabled={adding} onClick={() => { setFileRows(null); setFileName(''); }}>Remove file</Button>
            </>
          )}
        </Space>
        {error && <Alert type="error" showIcon message={error} style={{ marginTop: 12 }} />}
        {result && <Alert type="success" showIcon message={resultText(result)} style={{ marginTop: 12 }} />}
      </div>

      <div style={cardStyle}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
          <Input.Search
            allowClear
            placeholder="Search companies"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onSearch={(v) => { setPage(1); setSelected([]); setSearch(v.trim()); }}
            style={{ width: '100%', maxWidth: 320 }}
          />
          <div style={{ marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {selected.length > 0 && (
              <>
                <Button type="link" size="small" onClick={() => setSelected([])}>Clear selection</Button>
                <Button icon={<EditOutlined />} onClick={() => setBulk({ on: {}, values: {} })}>Edit selected ({selected.length.toLocaleString()})</Button>
                <Popconfirm
                  title={`Delete ${selected.length.toLocaleString()} selected ${selected.length === 1 ? 'company' : 'companies'}?`}
                  okText="Delete"
                  okButtonProps={{ danger: true }}
                  onConfirm={removeSelected}
                >
                  <Button danger icon={<DeleteOutlined />} loading={deleting}>Delete selected ({selected.length.toLocaleString()})</Button>
                </Popconfirm>
              </>
            )}
            {total > 0 && selected.length < total && (
              <Button loading={selectingAll} onClick={selectAll}>Select all ({total.toLocaleString()})</Button>
            )}
          </div>
        </div>
        <Table
          rowKey="_id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={rows}
          rowSelection={{ selectedRowKeys: selected, onChange: setSelected, preserveSelectedRowKeys: true }}
          scroll={{ x: 820 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: PAGE_SIZES,
            onChange: (p, size) => {
              if (size !== pageSize) { setPageSize(size); setPage(1); } else setPage(p);
            },
            showTotal: (t) => `${t.toLocaleString()} companies`,
          }}
        />
      </div>

      <Modal
        title="Edit company"
        open={!!editing}
        onCancel={() => setEditing(null)}
        onOk={saveEdit}
        okText="Save"
        confirmLoading={saving}
        destroyOnClose
      >
        <Form form={editForm} layout="vertical">
          <Form.Item name="name" label="Company name" rules={[{ required: true, message: 'Company name is required' }, { min: 2, max: 200, message: '2–200 characters' }]}>
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item name="category" label="Category">
            <Input maxLength={60} placeholder="e.g. Cat A" />
          </Form.Item>
          <Form.Item name="bankName" label="Bank name">
            <Input maxLength={80} placeholder="e.g. ADCB" />
          </Form.Item>
          <Form.Item name="notes" label="Notes">
            <Input.TextArea rows={3} maxLength={1000} showCount />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={`Edit ${num(selected.length)} selected ${selected.length === 1 ? 'company' : 'companies'}`}
        open={!!bulk}
        onCancel={() => setBulk(null)}
        onOk={saveBulk}
        okText="Save"
        confirmLoading={bulkSaving}
        destroyOnClose
      >
        {bulk && (
          <>
            <Typography.Paragraph type="secondary" style={{ fontSize: 13 }}>
              Tick the fields to change. A ticked field is set on every selected company; leave it empty to clear it. Company names stay as they are.
            </Typography.Paragraph>
            {BULK_FIELDS.map((f) => {
              const on = !!bulk.on[f.key];
              const input = {
                value: bulk.values[f.key] || '',
                disabled: !on,
                maxLength: f.max,
                placeholder: on ? f.placeholder : 'Not changed',
                onChange: (e) => setBulk((b) => ({ ...b, values: { ...b.values, [f.key]: e.target.value } })),
              };
              return (
                <div key={f.key} style={{ marginBottom: 14 }}>
                  <Checkbox
                    checked={on}
                    onChange={(e) => setBulk((b) => ({ ...b, on: { ...b.on, [f.key]: e.target.checked } }))}
                    style={{ marginBottom: 6 }}
                  >
                    {f.label}
                  </Checkbox>
                  {f.area ? <Input.TextArea rows={3} {...input} /> : <Input {...input} />}
                </div>
              );
            })}
          </>
        )}
      </Modal>
    </div>
  );
}
