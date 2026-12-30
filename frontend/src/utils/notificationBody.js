// Notifications page: the body line, minus what the title already says
// (the quoted note, the new stage, the "by <actor>" suffix).
export function cleanBody(body, type) {
  const text = body || '';
  // A clawback body ends with the free-text reason ("Cancelled by customer").
  // It has no actor suffix to strip, so it is never cut.
  if (type === 'reward_clawed_back') return text.trim();
  // An admin announcement is free text written for the reader: never cut.
  if (type === 'announcement') return text.trim();
  if (type === 'note_added') {
    return text.replace(/\s*—\s*".*$/, '').trim();
  }
  if (type === 'status_changed') {
    return text.replace(/\s*moved to\s+\S+.*$/i, '').replace(/\s*—\s*$/, '').trim();
  }
  if (type === 'lead_created') {
    return text.replace(/\s+submitted\s+by\s+[\w\s]+$/i, '').replace(/\s+submitted$/i, '').trim();
  }
  return text.replace(/\s+by\s+[\w\s]+[:.]?\s*/gi, ' ').replace(/\s{2,}/g, ' ').trim();
}
