const { incrementRateLimit } = require("../config/redis");

/**
 * Redis-backed fixed-window rate limiter for order creation.
 * Falls open if Redis is not configured or unavailable.
 */
function orderRateLimiter(options = {}) {
  return async function rateLimitMiddleware(req, res, next) {
    const maxRequests = Number(
      options.max ?? process.env.RATE_LIMIT_MAX ?? 30
    );
    const windowSec = Number(
      options.windowSec ?? process.env.RATE_LIMIT_WINDOW_SEC ?? 60
    );

    if (!maxRequests || maxRequests <= 0) {
      return next();
    }

    const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
    const key = `ratelimit:orders:${clientIp}`;
    const count = await incrementRateLimit(key, windowSec);

    if (count === null) {
      return next();
    }

    const remaining = Math.max(0, maxRequests - count);
    res.setHeader("X-RateLimit-Limit", String(maxRequests));
    res.setHeader("X-RateLimit-Remaining", String(remaining));

    if (count > maxRequests) {
      return res.status(429).json({
        detail: "Too many order requests. Please wait a moment and try again.",
      });
    }

    return next();
  };
}

module.exports = { orderRateLimiter };
