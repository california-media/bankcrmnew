import { Upload, Typography } from 'antd';
import { UploadOutlined } from '@ant-design/icons';

// Picture picker for the loan / account product forms — same look as the card form.
export default function ProductImageUpload({ label, fileList, setFileList }) {
  return (
    <div style={{ marginBottom: 24 }}>
      <div style={{ marginBottom: 8 }}>{label}</div>
      <Upload
        listType="picture-card"
        fileList={fileList}
        beforeUpload={(file) => {
          setFileList([{ uid: file.uid, name: file.name, status: 'done', originFileObj: file, url: URL.createObjectURL(file) }]);
          return false;
        }}
        onRemove={() => { setFileList([]); return false; }}
        accept=".jpg,.jpeg,.png,.webp"
        maxCount={1}
      >
        {fileList.length === 0 && (
          <div>
            <UploadOutlined />
            <div style={{ marginTop: 8, fontSize: 12 }}>Upload</div>
          </div>
        )}
      </Upload>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        JPG, PNG, or WebP — max 10 MB
      </Typography.Text>
    </div>
  );
}
