import { useState } from 'react';
import { Select, Input, Button, Divider, Typography, message } from 'antd';
import { EditOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import api from '../api/client';

/**
 * Emoji picker for a card Reward Badge. Picks from the shared emoji list
 * (/badge-icons); the same dropdown also adds, edits and deletes list emojis.
 * Editing/deleting an emoji changes every card using it (done by the backend);
 * `onListChange({ type, emoji, oldEmoji, updatedCards })` lets the page refresh.
 */
export default function BadgeIconSelect({ id, value, onChange, icons = [], onListChange, style }) {
  // panel: null = add form, { mode: 'edit' | 'delete', icon }
  const [panel, setPanel] = useState(null);
  const [emoji, setEmoji] = useState('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const reset = () => { setPanel(null); setEmoji(''); setName(''); };
  const startEdit = (icon) => { setPanel({ mode: 'edit', icon }); setEmoji(icon.emoji); setName(icon.name); };

  const save = async () => {
    if (!emoji.trim() || !name.trim()) { message.warning('Enter an emoji and a name'); return; }
    setSaving(true);
    try {
      if (panel?.mode === 'edit') {
        const { data } = await api.put(`/badge-icons/${panel.icon._id}`, { emoji, name });
        message.success(data.updatedCards
          ? `Emoji updated on ${data.updatedCards} card${data.updatedCards !== 1 ? 's' : ''}`
          : 'Emoji updated');
        onListChange?.({ type: 'edit', oldEmoji: data.oldEmoji, emoji: data.emoji, updatedCards: data.updatedCards });
      } else {
        const { data } = await api.post('/badge-icons', { emoji, name });
        message.success('Emoji added');
        onListChange?.({ type: 'add', emoji: data.emoji, updatedCards: 0 });
        onChange?.(data.emoji); // added from this badge's dropdown: use it here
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
      const { data } = await api.delete(`/badge-icons/${panel.icon._id}`);
      message.success(data.updatedCards
        ? `Emoji deleted and removed from ${data.updatedCards} card${data.updatedCards !== 1 ? 's' : ''}`
        : 'Emoji deleted');
      onListChange?.({ type: 'delete', emoji: data.emoji, updatedCards: data.updatedCards });
      reset();
    } catch (err) {
      message.error(err.response?.data?.message || 'Delete failed');
    } finally {
      setSaving(false);
    }
  };

  // Keys typed in the panel must not reach the Select (Enter would pick an option, Backspace clear it)
  const keepKeys = (e) => e.stopPropagation();
  const rowButton = (handler) => (e) => { e.stopPropagation(); handler(); };

  const panelBody = panel?.mode === 'delete' ? (
    <div style={{ padding: '4px 8px 8px' }}>
      <Typography.Text style={{ display: 'block', fontSize: 13, marginBottom: 8 }}>
        <span style={{ fontSize: 16 }}>{panel.icon.emoji}</span> {panel.icon.name}{' '}
        {panel.icon.cards
          ? <>is used on <b>{panel.icon.cards} card{panel.icon.cards !== 1 ? 's' : ''}</b>. Still want to delete?</>
          : <>is not used on any card. Delete it?</>}
      </Typography.Text>
      <div style={{ display: 'flex', gap: 8 }}>
        <Button danger type="primary" size="small" loading={saving} onClick={confirmDelete}>Yes, delete</Button>
        <Button size="small" onClick={reset} disabled={saving}>No</Button>
      </div>
    </div>
  ) : (
    <div style={{ padding: '4px 8px 8px' }}>
      <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
        {panel?.mode === 'edit' ? 'Edit emoji (changes it on every card using it)' : 'Add a new emoji'}
      </Typography.Text>
      <div style={{ display: 'flex', gap: 6 }}>
        <Input
          value={emoji}
          onChange={(e) => setEmoji(e.target.value)}
          onKeyDown={keepKeys}
          placeholder="🙂"
          maxLength={16}
          style={{ width: 52, textAlign: 'center', fontSize: 16 }}
        />
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { keepKeys(e); if (e.key === 'Enter') save(); }}
          placeholder="Name, e.g. Groceries"
          maxLength={40}
          style={{ flex: 1 }}
        />
        <Button type="primary" icon={panel?.mode === 'edit' ? null : <PlusOutlined />} loading={saving} onClick={save}>
          {panel?.mode === 'edit' ? 'Save' : 'Add'}
        </Button>
        {panel?.mode === 'edit' && <Button onClick={reset} disabled={saving}>Cancel</Button>}
      </div>
      <Typography.Text type="secondary" style={{ display: 'block', fontSize: 11, marginTop: 4 }}>
        To type an emoji: Ctrl + Cmd + Space (Mac) or Windows key + . (Windows)
      </Typography.Text>
    </div>
  );

  return (
    <Select
      id={id}
      value={value || undefined}
      onChange={(v) => onChange?.(v ?? '')}
      onOpenChange={(open) => { if (!open) reset(); }}
      options={icons.map((i) => ({ value: i.emoji, label: i.emoji, name: i.name, icon: i }))}
      showSearch={{
        filterOption: (input, opt) => `${opt.name} ${opt.value}`.toLowerCase().includes(input.trim().toLowerCase()),
      }}
      allowClear
      placeholder="Icon"
      popupMatchSelectWidth={340}
      virtual={false}
      labelRender={({ value: v }) => <span style={{ fontSize: 18, lineHeight: 1 }}>{v}</span>}
      optionRender={(opt) => {
        const icon = opt.data.icon;
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 18, width: 24, textAlign: 'center' }}>{icon.emoji}</span>
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{icon.name}</span>
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
              {icon.cards} card{icon.cards !== 1 ? 's' : ''}
            </Typography.Text>
            <Button size="small" type="text" icon={<EditOutlined />} title="Edit" onClick={rowButton(() => startEdit(icon))} />
            <Button size="small" type="text" danger icon={<DeleteOutlined />} title="Delete" onClick={rowButton(() => setPanel({ mode: 'delete', icon }))} />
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
      style={{ width: 84, ...style }}
    />
  );
}
