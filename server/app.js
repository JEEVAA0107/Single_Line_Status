const path = require('path');
const express = require('express');
const cors = require('cors');
const readOnlyGuard = require('./middleware/readOnlyGuard');
const {
  jsonCompressionMiddleware,
  createCompressedStaticMiddleware,
  sendCompressedFile
} = require('./middleware/compression');
const apiRoutes = require('./routes');

function createApp() {
  const app = express();
  const publicDir = path.join(__dirname, '..', 'public');

  app.disable('x-powered-by');
  app.use(cors());
  app.use(express.json());
  app.use(jsonCompressionMiddleware);
  app.use(readOnlyGuard);

  // API Routes
  app.use('/api', apiRoutes);

  // Serve compressed & ETag-cached static text assets (.js, .css, .html, .svg)
  app.use(createCompressedStaticMiddleware(publicDir));

  // Serve remaining static assets (images, fonts, icons)
  app.use(express.static(publicDir, {
    maxAge: '1d',
    etag: true,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (/\.(png|jpe?g|webp|gif|ico|woff2?)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=604800');
      }
    }
  }));

  // Clean URL page routes (Express 5 compatible)
  const pageRoutes = [
    ['/order/:id', 'order.html'],
    [['/orders-status', '/orders-timeline'], 'orders-status.html'],
    [['/yarn', '/yarn-department'], 'yarn.html'],
    [['/greigh', '/greigh-section'], 'greigh.html'],
    [['/finished', '/finished-cloth', '/cloth-pur-inw'], 'finished.html'],
    [['/dyeing', '/dying', '/dyeing-department'], 'dyeing.html'],
    [['/stock', '/stock-reports', '/yarn-stock'], 'stock.html'],
    [['/cloth-process-stock', '/process-stock', '/cloth-processing-stock'], 'cloth-process-stock.html'],
    [['/grey-stock', '/ibpo-grey-stock', '/stock-report-ibpo'], 'grey-stock.html'],
    [['/final-stock', '/ibpo-final-stock', '/stock-report-ibpo-final'], 'final-stock.html'],
    [['/dyed-color-stock', '/dyed-yarn-stock', '/color-stock'], 'dyed-color-stock.html'],
    [['/ocr-pnl', '/ocr', '/profit-loss', '/buyer-order-exp'], 'ocr-pnl.html'],
    [['/vendor-inspection', '/grey-inspection', '/gray-inspection', '/unwash-inspection', '/finished-inspection'], 'vendor-inspection.html']
  ];
  for (const [routePath, htmlFile] of pageRoutes) {
    app.get(routePath, (req, res) => sendCompressedFile(req, res, path.join(publicDir, htmlFile)));
  }

  // SPA Fallback
  app.use((req, res) => {
    if (req.path.startsWith('/api')) {
      return res.status(404).json({ error: 'Endpoint not found' });
    }
    return sendCompressedFile(req, res, path.join(publicDir, 'index.html'));
  });

  app.warmLandingCaches = apiRoutes.warmLandingCaches;
  return app;
}

module.exports = { createApp };
