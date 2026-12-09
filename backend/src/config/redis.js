const Redis = require("ioredis");

let client = null;
let isReady = false;

/**
 * Initialize Redis client if REDIS_URL is provided.
 * Fails open so the API remains available even if Redis is unreachable.
 */
function initRedis(url = process.env.REDIS_URL) {
  if (!url) {
    return null;
  }

  if (client) {
    return client;
  }

  client = new Redis(url, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
    retryStrategy(times) {
      if (times > 3) return null;
      return Math.min(times * 200, 1000);
    },
  });

  client.on("ready", () => {
    isReady = true;
  });

  client.on("error", (err) => {
    isReady = false;
    if (process.env.NODE_ENV !== "test") {
      console.warn("[redis] unavailable, falling back:", err.message);
    }
  });

  client.on("end", () => {
    isReady = false;
  });

  client.connect().catch(() => {
    isReady = false;
  });

  return client;
}

/**
 * Allow injecting a mock/test Redis client in automated tests.
 */
function setRedisClient(customClient) {
  client = customClient;
  isReady = Boolean(customClient);
}

function getRedisStatus() {
  if (!client) return "disabled";
  return isReady ? "connected" : "disconnected";
}

async function getCache(key) {
  if (!client || !isReady) return null;
  try {
    const raw = await client.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function setCache(key, value, ttlSeconds = 60) {
  if (!client || !isReady) return false;
  try {
    await client.set(key, JSON.stringify(value), "EX", ttlSeconds);
    return true;
  } catch {
    return false;
  }
}

async function invalidatePrefix(prefix) {
  if (!client || !isReady) return;
  try {
    const keys = await client.keys(`${prefix}*`);
    if (keys.length > 0) {
      await client.del(...keys);
    }
  } catch {
    // Ignore cache invalidation errors on fallback
  }
}

async function incrementRateLimit(key, windowSec) {
  if (!client || !isReady) return null;
  try {
    const count = await client.incr(key);
    if (count === 1) {
      await client.expire(key, windowSec);
    }
    return count;
  } catch {
    return null;
  }
}

async function closeRedis() {
  if (client && typeof client.quit === "function") {
    try {
      await client.quit();
    } catch {
      // ignore
    }
  }
  client = null;
  isReady = false;
}

module.exports = {
  initRedis,
  setRedisClient,
  getRedisStatus,
  getCache,
  setCache,
  invalidatePrefix,
  incrementRateLimit,
  closeRedis,
};
