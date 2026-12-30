import { UPLOADS_BASE } from './uploads';
import api from '../api/client';

// Picture URL for any product, or null if it has none.
// Cards keep their `cardImage`; loan and account products use `productImage`.
export default function productImageUrl(productType, product) {
  if (!product) return null;
  if (productType === 'credit_card') return product.cardImage ? `${UPLOADS_BASE}/card-images/${product.cardImage}` : null;
  if (!product.productImage) return null;
  const folder = productType === 'account' ? 'account-images' : 'loan-images';
  return `${UPLOADS_BASE}/${folder}/${product.productImage}`;
}

// The picker's starting list for a product being edited.
export const initialImageList = (productType, product) => {
  const url = productImageUrl(productType, product);
  return url ? [{ uid: '-1', name: product.productImage, status: 'done', url }] : [];
};

// After the product is saved: upload a newly picked picture, or remove the
// old one if it was taken out. `basePath` is e.g. '/loan-products'.
export async function saveProductImage(basePath, productId, fileList, hadImage) {
  const picked = fileList.find((f) => f.originFileObj);
  if (picked) {
    const fd = new FormData();
    fd.append('image', picked.originFileObj);
    await api.post(`${basePath}/${productId}/image`, fd);
  } else if (fileList.length === 0 && hadImage) {
    await api.delete(`${basePath}/${productId}/image`);
  }
}
