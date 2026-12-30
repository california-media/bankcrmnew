import { Tag } from 'antd';

// Options for a consent dropdown. The lead's own consent is always included,
// so the box shows its name (e.g. "Sent") — never its raw ID — even when the
// consent list failed to load or that consent was switched off in settings.
export default function consentOptions(statuses, current) {
  const list = current?._id && !statuses.some((s) => String(s._id) === String(current._id))
    ? [...statuses, current]
    : statuses;
  return list.map((s) => ({
    value: String(s._id),
    searchText: s.label,
    label: <Tag color={s.color} style={{ margin: 0 }}>{s.label}</Tag>,
  }));
}
