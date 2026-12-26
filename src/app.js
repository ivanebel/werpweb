'use strict';

const path = require('node:path');
const express = require('express');
const ejs = require('ejs');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const methodOverride = require('method-override');

const config = require('./config');
const { getPool } = require('./db');
const { locale, sessionFlash, csrf, webLocals, localizeResponses, requireAuth, requireRole } = require('./middleware/web');

const authRoutes = require('./routes/auth');
const languageRoutes = require('./routes/language');
const dashboardRoutes = require('./routes/dashboard');
const searchRoutes = require('./routes/search');
const customerRoutes = require('./routes/customers');
const supplierRoutes = require('./routes/suppliers');
const employeeRoutes = require('./routes/employees');
const payrollRoutes = require('./routes/payroll');
const additionalPaymentsRoutes = require('./routes/additionalPayments');
const employeePayrollRoutes = require('./routes/employeePayroll');
const shiftRoutes = require('./routes/shifts');
const attendanceRoutes = require('./routes/attendance');
const vacationRoutes = require('./routes/vacations');
const productRoutes = require('./routes/products');
const categoryRoutes = require('./routes/categories');
const brandRoutes = require('./routes/brands');
const salesOrderRoutes = require('./routes/salesOrders');
const purchaseOrderRoutes = require('./routes/purchaseOrders');
const salesInvoiceRoutes = require('./routes/salesInvoices');
const purchaseInvoiceRoutes = require('./routes/purchaseInvoices');
const paymentRoutes = require('./routes/payments');
const checkRoutes = require('./routes/checks');
const deliveryRoutes = require('./routes/deliveries');
const palletVoucherRoutes = require('./routes/palletVouchers');
const carrierRoutes = require('./routes/carriers');
const bankAccountRoutes = require('./routes/bankAccounts');
const manufacturingRoutes = require('./routes/manufacturing');
const posRoutes = require('./routes/pos');
const internalOrderRoutes = require('./routes/internalOrders');
const posCatalogApiRoutes = require('./routes/posCatalogApi');
const financeRoutes = require('./routes/finance');
const simulatorRoutes = require('./routes/simulator');
const cashflowRoutes = require('./routes/cashflow');
const priceRoutes = require('./routes/prices');
const taxRoutes = require('./routes/taxes');
const salesArcaImportRoutes = require('./routes/salesArcaImport');
const emailRoutes = require('./routes/emails');
const incidentRoutes = require('./routes/incidents');
const taskRoutes = require('./routes/tasks');
const attendancePortalRoutes = require('./routes/attendancePortal');
const settingsRoutes = require('./routes/settings');

async function createApp() {
  const app = express();
  const root = config.root;
  // Bust browser caches for CSS/JS after each restart. The production static
  // handler caches public assets for 7 days, so a versioned URL is required to
  // deliver sidebar/theme changes immediately after a deploy.
  app.locals.assetVersion = process.env.ASSET_VERSION || Date.now().toString(36);

  const viewsDir = path.join(root, 'src', 'views');
  app.set('view engine', 'ejs');
  app.set('views', viewsDir);
  // Absolute includes such as include('/layouts/head') resolve against the views root.
  app.engine('ejs', (filePath, options, callback) => {
    ejs.renderFile(filePath, options, { root: viewsDir }, callback);
  });
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  app.use(
    express.static(path.join(root, 'public'), {
      maxAge: config.isProduction ? '7d' : 0,
      etag: true,
    }),
  );
  app.use(
    '/vendor/apexcharts',
    express.static(path.join(root, 'node_modules', 'apexcharts', 'dist'), { maxAge: '7d' }),
  );
  app.use(
    '/vendor/pdfjs',
    express.static(path.join(root, 'node_modules', 'pdfjs-dist', 'build'), { maxAge: '7d' }),
  );
  app.use(
    '/vendor/jsqr',
    express.static(path.join(root, 'node_modules', 'jsqr', 'dist'), { maxAge: '7d' }),
  );

  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(methodOverride('_method'));

  // Public, token-protected API for the local POS agent. It is mounted before
  // the session and CSRF middleware because the agent does not use a browser
  // login and must be able to refresh the catalog offline.
  app.use('/api/pos/v1', posCatalogApiRoutes);

  const store = new MySQLStore(
    {
      createDatabaseTable: true,
      clearExpired: true,
      checkExpirationInterval: 15 * 60 * 1000,
      expiration: 8 * 60 * 60 * 1000,
      endConnectionOnClose: false,
      schema: {
        tableName: 'sessions',
        columnNames: { session_id: 'session_id', expires: 'expires', data: 'data' },
      },
    },
    getPool(),
  );
  await store.onReady();

  app.use(
    session({
      name: 'werp.sid',
      secret: config.sessionSecret,
      store,
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.isProduction ? 'auto' : false,
        maxAge: 8 * 60 * 60 * 1000,
      },
    }),
  );

  app.use(locale);
  app.use(sessionFlash);
  // Multipart bodies must be parsed before the CSRF middleware can read _csrf.
  app.use('/attendance/import/preview', attendanceRoutes.importUpload);
  app.use('/finance/costs/actuals/import', financeRoutes.actualsUpload);
  app.use(csrf);
  app.use(webLocals);
  app.use((req, res, next) => {
    res.locals.assetVersion = app.locals.assetVersion;
    next();
  });
  app.use(localizeResponses);

  app.use(languageRoutes);
  app.use(authRoutes);
  app.use(attendancePortalRoutes);
  app.use(requireAuth);

  const managementOnly = requireRole('admin', 'manager');

  app.use('/', dashboardRoutes);
  app.use('/search', searchRoutes);
  app.use('/customers', managementOnly, customerRoutes);
  app.use('/suppliers', managementOnly, supplierRoutes);
  app.use('/employees', managementOnly, employeeRoutes);
  app.use('/payroll/contractors', managementOnly, payrollRoutes);
  app.use('/payroll/additional', managementOnly, additionalPaymentsRoutes);
  app.use('/payroll/employees', managementOnly, employeePayrollRoutes);
  app.use('/shifts', managementOnly, shiftRoutes);
  app.use('/attendance', managementOnly, attendanceRoutes);
  app.use('/vacations', managementOnly, vacationRoutes);
  app.use('/products', productRoutes);
  app.use('/product-categories', categoryRoutes);
  app.use('/brands', brandRoutes);
  app.use('/sales-orders', salesOrderRoutes);
  app.use('/purchase-orders', purchaseOrderRoutes);
  app.use('/sales/import-arca', managementOnly, salesArcaImportRoutes);
  app.use('/sales', managementOnly, salesInvoiceRoutes);
  app.use('/purchases', managementOnly, purchaseInvoiceRoutes);
  app.use('/payments', managementOnly, paymentRoutes);
  app.use('/checks', managementOnly, checkRoutes);
  app.use('/deliveries', deliveryRoutes);
  app.use('/pallet-vouchers', palletVoucherRoutes);
  app.use('/carriers', requireRole('admin', 'manager'), carrierRoutes);
  app.use('/bank-accounts', requireRole('admin', 'manager'), bankAccountRoutes);
  app.use('/manufacturing', manufacturingRoutes);
  app.use('/pos/internal-orders', internalOrderRoutes);
  app.use('/pos', posRoutes);
  app.use('/finance/simulator', requireRole('admin', 'manager'), simulatorRoutes);
  app.use('/finance/cash', requireRole('admin', 'manager'), cashflowRoutes);
  app.use('/finance/prices', requireRole('admin', 'manager'), priceRoutes);
  app.use('/finance/taxes', requireRole('admin', 'manager'), taxRoutes);
  app.use('/finance', requireRole('admin', 'manager'), financeRoutes);
  app.use('/incidents', incidentRoutes);
  app.use('/tasks', taskRoutes);
  app.use('/emails', emailRoutes);
  app.use('/', settingsRoutes);

  app.use((req, res) => {
    res.status(404).render('errors/404', {
      title: req.t('Page not found'),
      active: '',
      breadcrumbs: [],
    });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) console.error(err.stack || err);
    if (res.headersSent) return;
    const errorLocale = req.locale || res.locals.locale || 'en';
    res.status(status).render('errors/error', {
      title: status === 403 ? req.t('Access denied') : req.t('Something went wrong'),
      active: '',
      breadcrumbs: [],
      status,
      message:
        status >= 500 && config.isProduction
          ? req.t('An unexpected error occurred. Please try again or contact your administrator.')
          : err.message,
      // Errors can happen before webLocals runs (for example, a CSRF failure).
      // Supply the layout locals the error page needs so it still renders.
      htmlLang: errorLocale,
      locale: errorLocale,
      csrfToken: res.locals.csrfToken || '',
      jsMessages: res.locals.jsMessages || {},
      assetVersion: app.locals.assetVersion,
      settings: res.locals.settings || { company_name: 'WerpWeb' },
    });
  });

  return app;
}

module.exports = { createApp };
