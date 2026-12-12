const privateFiles = require('../utils/privateFiles');

const MAX_FILES = 100;

/**
 * POST /api/files/signed-urls  (any logged-in user)
 * Body: { files: [{ folder, name }] }   folder: lead-documents | receipts | bank-docs | support-files
 * 200:  { urls: { "<folder>/<name>": "<signed link>" }, expiresIn: 600 }
 * Files in other folders or with odd names are left out of `urls`.
 */
exports.signedUrls = async (req, res) => {
  try {
    const { files } = req.body || {};
    if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) {
      return res.status(400).json({ message: `Send 1 to ${MAX_FILES} files` });
    }
    const wanted = files.filter((f) => f && privateFiles.isAllowed(f.folder, f.name));
    const entries = await Promise.all(
      wanted.map(async (f) => [`${f.folder}/${f.name}`, await privateFiles.signedUrl(f.folder, f.name)]),
    );
    res.json({ urls: Object.fromEntries(entries), expiresIn: privateFiles.EXPIRES_IN });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
