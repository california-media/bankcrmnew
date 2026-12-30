import { message } from 'antd';
import api from '../api/client';

// Downloads an invoice's PDF as <invoiceNumber>.pdf.
export const downloadInvoicePdf = async (invoice) => {
  try {
    const res = await api.get(`/invoices/${invoice._id}/pdf`, { responseType: 'blob' });
    const url = window.URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${invoice.invoiceNumber}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  } catch {
    message.error('Download failed');
  }
};
