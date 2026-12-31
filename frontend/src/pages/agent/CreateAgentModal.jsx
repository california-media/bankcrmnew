import { useState } from 'react';
import { Form, Input, Modal, message } from 'antd';
import api from '../../api/client';
import { validateUAEPhone } from '../../utils/validatePhone';

/** The owner of a small agency creates an agent. The agent sets the password with a link from an email. */
export default function CreateAgentModal({ onClose, onReload }) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);

  const save = async (values) => {
    setSaving(true);
    try {
      const { data } = await api.post('/small-agencies/mine/agents', values);
      if (data.emailSent) {
        message.success(`${data.agent.name} is your agent now. We sent an email to ${data.agent.email} to set the password.`, 6);
      } else {
        Modal.warning({
          title: 'The agent is created, but the email could not be sent',
          content: `Ask ${data.agent.name} to open the login page and press "Forgot password" with ${data.agent.email}.`,
        });
      }
      onClose();
      onReload();
    } catch (err) {
      message.error(err.response?.data?.message || 'Could not create the agent');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="Create agent" open onCancel={onClose} onOk={form.submit} okText="Create agent" confirmLoading={saving} width={440}>
      <p style={{ margin: '0 0 16px', color: '#64748b' }}>
        The agent can start right away. We send an email with a link to set the password. You will not see the password.
      </p>
      <Form form={form} layout="vertical" onFinish={save} disabled={saving}>
        <Form.Item name="name" label="Full name" rules={[{ required: true, whitespace: true, message: 'Name is required' }]}>
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item
          name="email"
          label="Email"
          normalize={(v) => v.trim()}
          rules={[{ required: true, message: 'Email is required' }, { type: 'email', message: 'Please enter a valid email address' }]}
        >
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item name="phone" label="Mobile number" rules={[{ required: true, message: 'Mobile number is required' }, { validator: validateUAEPhone }]}>
          <Input autoComplete="off" inputMode="tel" placeholder="05X XXX XXXX" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
