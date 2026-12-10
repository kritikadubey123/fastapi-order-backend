/**
 * Protect admin product-write routes when ADMIN_API_KEY is configured.
 * Accepts X-Admin-Key header or Bearer token.
 */
function requireAdminKey(req, res, next) {
  const configuredKey = process.env.ADMIN_API_KEY;
  if (!configuredKey) {
    return next();
  }

  const headerKey = req.get("X-Admin-Key");
  const authHeader = req.get("Authorization") || "";
  const bearerKey = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";

  if (headerKey === configuredKey || bearerKey === configuredKey) {
    return next();
  }

  return res.status(401).json({
    detail: "Unauthorized: valid Admin Key required",
  });
}

module.exports = { requireAdminKey };
