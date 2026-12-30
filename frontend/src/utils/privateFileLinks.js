import { message } from 'antd';
import api from '../api/client';
import { fetchSignedUrls, fileKey } from './privateFiles';

// Customer documents open through short-lived signed links (utils/privateFiles.js).

export const postSignedUrls = (body) => api.post('/files/signed-urls', body).then((r) => r.data);

// Opens a customer document in a new tab. The tab is opened right away (so the
// browser doesn't block it as a pop-up), then sent to the fresh signed link.
export async function openPrivateFile(folder, name) {
  const win = window.open('', '_blank');
  try {
    const urls = await fetchSignedUrls([{ folder, name }], postSignedUrls);
    const url = urls[fileKey(folder, name)];
    if (!url) throw new Error('no link');
    if (win) {
      win.opener = null;
      win.location.href = url;
    } else {
      window.location.href = url;
    }
  } catch {
    if (win) win.close();
    message.error('Could not open the file. Please try again.');
  }
}
