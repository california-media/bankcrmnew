require('dotenv').config();
const express   = require('express');
const http      = require('http');
const { Server } = require('socket.io');
const jwt       = require('jsonwebtoken');
const cors      = require('cors');
const compression = require('compression');
const path      = require('path');
const connectDB = require('./config/db');
const { setIO } = require('./utils/io');

const REQUIRED_ENV = ['MONGO_URI', 'JWT_SECRET'];
const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`[fatal] Missing required env vars: ${missing.join(', ')}`);
  process.exit(1);
}

const app        = express();
// One nginx hop in front: req.ip is the caller's address (X-Forwarded-For), used by the invite-link matching
// and the per-IP rate limits.
app.set('trust proxy', 1);
const httpServer = http.createServer(app);

const io = new Server(httpServer, {
  cors: { origin: process.env.CLIENT_URL || 'http://localhost:5173', methods: ['GET', 'POST'] },
});

setIO(io);

io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('Unauthorized'));
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const User = require('./models/User');
    const user = await User.findById(decoded.id).select('_id isActive').lean();
    if (!user || !user.isActive) return next(new Error('Unauthorized'));
    socket.userId = String(decoded.id);
    next();
  } catch {
    next(new Error('Unauthorized'));
  }
});

io.on('connection', (socket) => {
  socket.join(String(socket.userId));
  socket.on('disconnect', () => {});
});

connectDB().then(async () => {
  const { ensureDefaults } = require('./controllers/legalPage.controller');
  await ensureDefaults();
});

const corsOptions = {
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};
app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));
app.use(compression());
// Company uploads and bulk deletes send up to 5,000 rows per request.
app.use('/api/admin/companies', express.json({ limit: '5mb' }));
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

app.get('/', (req, res) => res.json({ message: 'Bank CRM API' }));

app.use('/api/public',            require('./routes/public.routes'));
app.use('/api/auth',              require('./routes/auth.routes'));
app.use('/api/banks',             require('./routes/bank.routes'));
app.use('/api/agencies',          require('./routes/agency.routes'));
app.use('/api/leads',             require('./routes/lead.routes'));
app.use('/api/commission-rules',  require('./routes/commissionRule.routes'));
app.use('/api/volume-bonuses',    require('./routes/volumeBonus.routes'));
app.use('/api/admin/coins',       require('./routes/coinsAdmin.routes'));
app.use('/api/admin/product-of-month', require('./routes/productOfMonthAdmin.routes'));
app.use('/api/admin/companies',  require('./routes/companyAdmin.routes'));
app.use('/api/admin/email-settings', require('./routes/emailSettings.routes'));
app.use('/api/admin/welcome-email', require('./routes/welcomeEmail.routes'));
app.use('/api/admin/broadcasts',  require('./routes/broadcast.routes'));
app.use('/api/admin',             require('./routes/admin.routes'));
app.use('/api/card-products',     require('./routes/cardProduct.routes'));
app.use('/api/card-categories',   require('./routes/cardCategory.routes'));
app.use('/api/card-types',        require('./routes/cardType.routes'));
app.use('/api/badge-icons',       require('./routes/badgeIcon.routes'));
app.use('/api/loan-products',     require('./routes/loanProduct.routes'));
app.use('/api/account-products',  require('./routes/accountProduct.routes'));
app.use('/api/employees',         require('./routes/employee.routes'));
app.use('/api/agents-managed',    require('./routes/agent.routes'));
app.use('/api/employee-statuses', require('./routes/employeeStatus.routes'));
app.use('/api/agency-payouts',    require('./routes/agencyPayout.routes'));
app.use('/api/notifications',     require('./routes/notification.routes'));
app.use('/api/notices',           require('./routes/notice.routes'));
app.use('/api/inquiries',         require('./routes/inquiry.routes'));
app.use('/api/blogs',             require('./routes/blog.routes'));
app.use('/api/blog-categories',   require('./routes/blogCategory.routes'));
app.use('/api/webhooks',          require('./routes/webhook.routes'));
app.use('/api/legal',             require('./routes/legalPage.routes'));
app.use('/api/featured-products', require('./routes/featuredProduct.routes'));
app.use('/api/credit-notes',      require('./routes/creditNote.routes'));
app.use('/api/clawbacks',         require('./routes/clawback.routes'));
app.use('/api/payout-corrections', require('./routes/payoutCorrection.routes'));
app.use('/api/small-agencies',    require('./routes/smallAgency.routes'));
app.use('/api/files',             require('./routes/files.routes'));
app.use('/api/invoices',          require('./routes/invoice.routes'));
app.use('/api/company-settings',  require('./routes/companySettings.routes'));
app.use('/api/promotions',        require('./routes/promotion.routes'));
app.use('/api/sara-videos',       require('./routes/saraVideo.routes'));
app.use('/api/resources',         require('./routes/resource.routes'));
app.use('/api/super-agent',       require('./routes/superAgent.routes'));
app.use('/api/support-tickets',   require('./routes/supportTicket.routes'));
app.use('/api/coins',              require('./routes/coins.routes'));
app.use('/api/product-of-month',   require('./routes/productOfMonth.routes'));
app.use('/api/companies',          require('./routes/company.routes'));

app.use((err, req, res, _next) => {
  console.error(err);
  res.status(500).json({ message: err.message || 'Server error' });
});

const PORT = process.env.PORT || 5000;
httpServer.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  // Website product pages on AWS (off unless WEBSITE_BUCKET is set)
  require('./services/websitePages.service').start();
});
