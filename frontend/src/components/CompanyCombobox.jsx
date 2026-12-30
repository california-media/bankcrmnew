import { useEffect, useRef, useState } from 'react';
import { AutoComplete, Tag } from 'antd';
import { LoadingOutlined, SearchOutlined } from '@ant-design/icons';
import api from '../api/client';

// Free-text company input with suggestions from the super-admin company list.
// Works as a controlled Form.Item child (value/onChange). Suggestions only
// appear once something is typed. Admin / agency users also get each
// company's banks with category and notes (the server leaves them out for everyone else).
// Pass namesOnly to show just company names (used on the public referral form).
// If the lookup fails it simply behaves like a plain input.
const hint = (text) => <div style={{ padding: '4px 0', fontSize: 13, color: '#64748b' }}>{text}</div>;

export default function CompanyCombobox({ value, onChange, namesOnly, placeholder = 'Start typing to search companies', size, style, ...rest }) {
  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const timer = useRef(null);
  const seq = useRef(0);

  useEffect(() => () => clearTimeout(timer.current), []);

  const search = (text) => {
    clearTimeout(timer.current);
    const q = (text || '').trim();
    const mine = ++seq.current;
    setSearched(false);
    if (!q) { setOptions([]); setLoading(false); return; }
    setLoading(true);
    timer.current = setTimeout(async () => {
      try {
        const res = await api.get('/companies', { params: { q, limit: 8 } });
        if (mine !== seq.current) return;
        setOptions((res.data?.items || []).slice(0, 8).map((c) => ({
          value: c.name,
          label: !namesOnly && c.banks?.length ? (
            <div style={{ lineHeight: 1.35, padding: '2px 0' }}>
              <div style={{ fontWeight: 600 }}>{c.name}</div>
              {c.banks.map((b, i) => (
                <div key={i} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 12, color: '#64748b', whiteSpace: 'normal', marginTop: 2 }}>
                  {b.bankName && <span>{b.bankName}</span>}
                  {b.category && <Tag color="purple" style={{ margin: 0, fontSize: 11 }}>{b.category}</Tag>}
                  {b.notes && <span>{b.notes}</span>}
                </div>
              ))}
            </div>
          ) : c.name,
        })));
      } catch {
        if (mine === seq.current) setOptions([]);
      } finally {
        if (mine === seq.current) { setLoading(false); setSearched(true); }
      }
    }, 250);
  };

  let notFound = null;
  if (loading) notFound = hint(<><LoadingOutlined style={{ marginRight: 8 }} />Searching companies…</>);
  else if (searched) notFound = hint('Company not in our list. It will be saved as you typed it.');

  return (
    <AutoComplete
      value={value}
      onChange={onChange}
      onSearch={search}
      options={loading ? [] : options}
      notFoundContent={notFound}
      suffixIcon={loading ? <LoadingOutlined style={{ color: '#7c3aed' }} /> : <SearchOutlined style={{ color: '#94a3b8' }} />}
      placeholder={placeholder}
      size={size}
      style={{ width: '100%', ...style }}
      {...rest}
    />
  );
}
