/**
 * Strict Read-Only Security Guard Middleware
 * Rejects any non-idempotent or mutation HTTP requests.
 */
function readOnlyGuard(req, res, next) {
  const allowedMethods = ['GET', 'HEAD', 'OPTIONS'];
  
  if (!allowedMethods.includes(req.method.toUpperCase())) {
    return res.status(405).json({
      success: false,
      error: 'METHOD_NOT_ALLOWED',
      message: `Database modification request (${req.method}) is strictly prohibited. The Textile On-Time Delivery Dashboard operates in 100% READ-ONLY mode.`,
      readOnly: true
    });
  }

  // Security and Read-Only indicators
  res.setHeader('X-Dashboard-Mode', 'STRICT_READ_ONLY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');

  next();
}

module.exports = readOnlyGuard;
