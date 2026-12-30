import { useState } from 'react';
import { Select, Input, Button, Divider, Typography, message } from 'antd';
import { EditOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import api from '../api/client';
import { clearCardTypeLabels } from '../utils/cardTypes';

/**
 * Multi-select for a card's types (/card-types). The same dropdown also adds,
 * renames and deletes types. Deleting removes the type from every card using it
 * (done by the backend); `onListChange({ type, key, updatedCards })` lets the page refresh.
 */
export default function CardTypeSelect({ id, value, onChange, types = [], onListChange, style }) {
  // panel: null = add form, { mode: 'edit' | 'delete', type }
  const [panel, setPanel] = useState(null);
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const selected = value || [];

  const reset = () => { setPanel(null); setLabel(''); };
  const startEdit = (t) => { setPanel({ mode: 'edit', type: t }); setLabel(t.label); };

  const changed = (event) => {
    clearCardTypeLabels();
    onListChange?.(event);
  };

  const save = async () => {
    if (!label.trim()) { message.warning('Enter a card type name'); return; }
    setSaving(true);
    try {
      if (panel?.mode === 'edit') {
        await api.put(`/card-types/${panel.type._id}`, { label });
        message.success('Card type renamed');
        changed({ type: 'edit', key: panel.type.key, updatedCards: 0 });
      } else {
        const { data } = await api.post('/card-types', { label });
        message.success('Card type added');
        changed({ type: 'add', key: data.key, updatedCards: 0 });
        onChange?.([...selected, data.key]);
      }
      reset();
    } catch (err) {
      message.error(err.response?.data?.message || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    setSaving(true);
    try {
      const { data } = await api.delete(`/card-types/${panel.type._id}`);
      message.success(data.updatedCards
        ? `Card type deleted and removed from ${data.updatedCards} card${data.updatedCards !== 1 ? 's' : ''}`
        : 'Card type deleted');
      changed({ type: 'delete', key: data.key, updatedCards: data.updatedCards });
      reset();
    } catch (err) {
      message.error(err.response?.data?.message || 'Delete failed', 6);
    } finally {
      setSaving(false);
    }
  };

  // Keys typed in the panel must not reach the Select (Enter would pick an option, Backspace remove one)
  const keepKeys = (e) => e.stopPropagation();
  const rowButton = (handler) => (e) => { e.stopPropagation(); handler(); };

  const panelBody = panel?.mode === 'delete' ? (
    <div style={{ padding: '4px 8px 8px' }}>
      <Typography.Text style={{ display: 'block', fontSize: 13, marginBottom: 8 }}>
        <b>{panel.type.label}</b>{' '}
        {panel.type.cards
          ? <>is on <b>{panel.type.cards} card{panel.type.cards !== 1 ? 's' : ''}</b>. Deleting removes it from them. Still delete?</>
          : <>is not on any card. Delete it?</>}
      </Typography.Text>
      <div style={{ display: 'flex', gap: 8 }}>
        <Button danger type="primary" size="small" loading={saving} onClick={confirmDelete}>Yes, delete</Button>
        <Button size="small" onClick={reset} disabled={saving}>No</Button>
      </div>
    </div>
  ) : (
    <div style={{ padding: '4px 8px 8px' }}>
      <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
        {panel?.mode === 'edit' ? 'Rename card type (changes it on every card)' : 'Add a new card type'}
      </Typography.Text>
      <div style={{ display: 'flex', gap: 6 }}>
        <Input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => { keepKeys(e); if (e.key === 'Enter') save(); }}
          placeholder="Name, e.g. Metal"
          maxLength={40}
          style={{ flex: 1 }}
        />
        <Button type="primary" icon={panel?.mode === 'edit' ? null : <PlusOutlined />} loading={saving} onClick={save}>
          {panel?.mode === 'edit' ? 'Save' : 'Add'}
        </Button>
        {panel?.mode === 'edit' && <Button onClick={reset} disabled={saving}>Cancel</Button>}
      </div>
    </div>
  );

  return (
    <Select
      id={id}
      mode="multiple"
      value={selected}
      onChange={(v) => onChange?.(v)}
      onOpenChange={(open) => { if (!open) reset(); }}
      options={types.map((t) => ({ value: t.key, label: t.label, type: t }))}
      showSearch={{
        filterOption: (input, opt) => opt.label.toLowerCase().includes(input.trim().toLowerCase()),
      }}
      allowClear
      placeholder="Select card types"
      virtual={false}
      optionRender={(opt) => {
        const t = opt.data.type;
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.label}</span>
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
              {t.cards} card{t.cards !== 1 ? 's' : ''}
            </Typography.Text>
            <Button size="small" type="text" icon={<EditOutlined />} title="Rename" onClick={rowButton(() => startEdit(t))} />
            <Button size="small" type="text" danger icon={<DeleteOutlined />} title="Delete" onClick={rowButton(() => setPanel({ mode: 'delete', type: t }))} />
          </div>
        );
      }}
      popupRender={(menu) => (
        <>
          {menu}
          <Divider style={{ margin: '6px 0' }} />
          {panelBody}
        </>
      )}
      style={style}
    />
  );
}
