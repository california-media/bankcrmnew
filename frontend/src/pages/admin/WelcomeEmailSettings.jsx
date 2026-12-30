import { useEffect, useRef, useState } from 'react';
import Quill from 'quill';
import 'quill/dist/quill.snow.css';
import { Input, Button, Switch, Typography, Spin, Select, Modal, Space, Upload, message } from 'antd';
import { EyeOutlined, SendOutlined, PaperClipOutlined, UploadOutlined, DeleteOutlined } from '@ant-design/icons';
import api from '../../api/client';

const cardStyle = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 20, maxWidth: 760 };

const TOOLBAR = [
  [{ header: [2, 3, false] }],
  ['bold', 'italic', 'underline'],
  [{ color: [] }, { background: [] }],
  [{ align: [] }],
  [{ list: 'ordered' }, { list: 'bullet' }],
  ['link', 'image'],
  ['clean'],
];

const MAX_ATTACHMENTS = 5;
const fileSize = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

const uploadImage = async (file) => {
  const fd = new FormData();
  fd.append('image', file);
  const { data } = await api.post('/admin/welcome-email/image', fd);
  return data.url;
};

// Images go to S3 and into the email as links — the toolbar button, paste
// and drag-and-drop all land here instead of Quill's inline base64 default.
const insertImages = async (quill, index, files) => {
  const images = [...files].filter((f) => f.type.startsWith('image/'));
  for (const file of images) {
    try {
      const url = await uploadImage(file);
      quill.insertEmbed(index, 'image', url, 'user');
      index += 1;
    } catch (err) {
      message.error(err.response?.data?.message || 'Image upload failed');
    }
  }
  quill.setSelection(index, 0, 'user');
};

// Uncontrolled editor: the saved HTML is pasted once on mount; edits go up as
// email-ready (semantic) HTML. Mount it only after the template has loaded.
// onChange / onReady are read once, so pass stable functions (a state setter).
function EmailBodyEditor({ initialHtml, onChange, onReady }) {
  const wrapperRef = useRef(null);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const container = document.createElement('div');
    wrapper.appendChild(container);

    const quill = new Quill(container, {
      theme: 'snow',
      modules: {
        toolbar: {
          container: TOOLBAR,
          handlers: {
            image: () => {
              const input = document.createElement('input');
              input.type = 'file';
              input.accept = 'image/png,image/jpeg,image/gif,image/webp';
              input.onchange = () => insertImages(quill, (quill.getSelection(true) || { index: quill.getLength() }).index, input.files);
              input.click();
            },
          },
        },
        uploader: { handler: (range, files) => insertImages(quill, range.index, files) },
      },
    });
    quill.root.style.minHeight = '320px';
    if (initialHtml) quill.clipboard.dangerouslyPasteHTML(initialHtml);
    quill.on('text-change', () => onChange(quill.getSemanticHTML()));
    onReady(quill);

    return () => { wrapper.innerHTML = ''; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={wrapperRef} style={{ background: '#fff' }} />;
}

export default function WelcomeEmailSettings() {
  const [tpl, setTpl] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [subject, setSubject] = useState('');
  const [bodyHtml, setBodyHtml] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [uploading, setUploading] = useState(0);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [preview, setPreview] = useState(null);
  const quillRef = useRef(null);

  useEffect(() => {
    api.get('/admin/welcome-email')
      .then(({ data }) => {
        setTpl(data);
        setEnabled(data.enabled);
        setSubject(data.subject);
        setBodyHtml(data.bodyHtml);
        setAttachments(data.attachments || []);
      })
      .catch((err) => message.error(err.response?.data?.message || 'Failed to load the welcome email'));
  }, []);

  const insertField = (key) => {
    const quill = quillRef.current;
    if (!quill) return;
    const index = (quill.getSelection(true) || { index: quill.getLength() }).index;
    quill.insertText(index, `{{${key}}}`, 'user');
    quill.setSelection(index + key.length + 4, 0, 'user');
  };

  // Uploads straight away; the list is kept with the design on Save.
  const uploadAttachment = async ({ file, onSuccess, onError }) => {
    if (attachments.length + uploading >= MAX_ATTACHMENTS) {
      message.error(`Up to ${MAX_ATTACHMENTS} attachments`);
      onError(new Error('limit'));
      return;
    }
    setUploading((n) => n + 1);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const { data } = await api.post('/admin/welcome-email/attachment', fd);
      setAttachments((list) => [...list, data]);
      onSuccess(data);
    } catch (err) {
      message.error(err.response?.data?.message || `${file.name}: upload failed`);
      onError(err);
    } finally {
      setUploading((n) => n - 1);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await api.put('/admin/welcome-email', { enabled, subject, bodyHtml, attachments });
      setTpl(data);
      message.success('Welcome email saved');
    } catch (err) {
      message.error(err.response?.data?.message || 'Failed to save the welcome email');
    } finally {
      setSaving(false);
    }
  };

  const openPreview = async () => {
    try {
      const { data } = await api.post('/admin/welcome-email/preview', { subject, bodyHtml });
      setPreview(data);
    } catch (err) {
      message.error(err.response?.data?.message || 'Preview failed');
    }
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const { data } = await api.post('/admin/welcome-email/test', { subject, bodyHtml, attachments });
      message.success(`Test email sent to ${data.to}`);
    } catch (err) {
      message.error(err.response?.data?.message || 'Test email failed');
    } finally {
      setTesting(false);
    }
  };

  if (!tpl) return <div style={cardStyle}><Spin /></div>;

  return (
    <div style={cardStyle}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
        <Switch checked={enabled} onChange={setEnabled} />
        <span style={{ fontWeight: 600 }}>Send this design to new agents, super agents and small agencies</span>
      </div>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
        While this is off, the current built-in welcome email is sent. The MySilah logo at the top and the footer are added automatically.
      </Typography.Paragraph>

      <div style={{ fontWeight: 600, marginBottom: 6 }}>Subject</div>
      <Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} style={{ marginBottom: 16 }} />

      <div style={{ fontWeight: 600, marginBottom: 6 }}>Email</div>
      <Select
        placeholder="Insert field"
        value={null}
        onChange={insertField}
        options={tpl.fields.map((f) => ({ value: f.key, label: f.label }))}
        style={{ width: 220, marginBottom: 8 }}
      />
      <EmailBodyEditor initialHtml={tpl.bodyHtml} onChange={setBodyHtml} onReady={(q) => { quillRef.current = q; }} />
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8 }}>
        Fields like {'{{name}}'} work in the subject too. To link a field, select the text, click the link button and type the field, e.g. {'{{referral_link}}'}. The super agent / small agency code is blank for normal agents.
      </Typography.Paragraph>

      <div style={{ fontWeight: 600, margin: '8px 0 6px' }}>Attachments</div>
      {attachments.map((a, i) => (
        <div key={a.url} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', border: '1px solid #e2e8f0', borderRadius: 8, marginBottom: 6 }}>
          <PaperClipOutlined style={{ color: '#64748b' }} />
          <a href={a.url} target="_blank" rel="noopener noreferrer" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</a>
          <span style={{ fontSize: 12, color: '#94a3b8' }}>{fileSize(a.size)}</span>
          <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => setAttachments((list) => list.filter((_, j) => j !== i))} />
        </div>
      ))}
      <Upload
        multiple
        showUploadList={false}
        customRequest={uploadAttachment}
        accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.gif,.webp"
        disabled={attachments.length >= MAX_ATTACHMENTS}
      >
        <Button icon={<UploadOutlined />} loading={uploading > 0} disabled={attachments.length >= MAX_ATTACHMENTS}>Add attachment</Button>
      </Upload>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 6 }}>
        PDF, Word, Excel or images — up to {MAX_ATTACHMENTS} files, 10 MB each, 20 MB in total. Sent with every welcome email using this design.
      </Typography.Paragraph>

      <Space wrap style={{ marginTop: 8 }}>
        <Button type="primary" loading={saving} onClick={save}>Save</Button>
        <Button icon={<EyeOutlined />} onClick={openPreview}>Preview</Button>
        <Button icon={<SendOutlined />} loading={testing} onClick={sendTest}>Send test email to me</Button>
      </Space>

      <Modal
        open={!!preview}
        onCancel={() => setPreview(null)}
        footer={null}
        width={700}
        title={preview ? <span style={{ fontWeight: 500 }}>Subject: {preview.subject}</span> : null}
      >
        {preview && (
          <>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Shown with a sample partner (Ahmed Khan).
              {attachments.length > 0 && <> Attachments: {attachments.map((a) => a.name).join(', ')}</>}
            </Typography.Text>
            <iframe title="Welcome email preview" sandbox="" srcDoc={preview.html} style={{ width: '100%', height: 620, border: '1px solid #e2e8f0', borderRadius: 8, marginTop: 8 }} />
          </>
        )}
      </Modal>
    </div>
  );
}
