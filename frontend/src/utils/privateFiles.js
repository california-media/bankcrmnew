// Customer documents (lead documents, receipts, bank documents, support files) open
// through short-lived signed links from the backend (POST /files/signed-urls), only
// for logged-in users. A link stops working after 10 minutes, so it is fetched when
// the file is opened, not stored. Screens use components/PrivateFile.jsx.

export const PRIVATE_FOLDERS = ['lead-documents', 'receipts', 'bank-docs', 'support-files'];

export const fileKey = (folder, name) => `${folder}/${name}`;

// Links are refreshed before they run out (they last 10 minutes).
export const REFRESH_MS = 8 * 60 * 1000;

// Asks the backend for links to `files` ([{ folder, name }]); `post(body)` sends the
// request and resolves to its JSON. Resolves to { "<folder>/<name>": url }.
export async function fetchSignedUrls(files, post) {
  const wanted = [];
  const seen = new Set();
  for (const f of files || []) {
    if (!f?.name || !PRIVATE_FOLDERS.includes(f.folder)) continue;
    const key = fileKey(f.folder, f.name);
    if (seen.has(key)) continue;
    seen.add(key);
    wanted.push({ folder: f.folder, name: f.name });
  }
  if (!wanted.length) return {};
  const urls = {};
  for (let i = 0; i < wanted.length; i += 100) {
    const data = await post({ files: wanted.slice(i, i + 100) });
    Object.assign(urls, data?.urls || {});
  }
  return urls;
}
