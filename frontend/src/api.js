const BASE_URL = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

async function request(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `Request failed (${res.status})`);
  }

  return {
    data,
    cacheStatus: res.headers.get("X-Cache") || null,
    rateLimitRemaining: res.headers.get("X-RateLimit-Remaining") || null,
  };
}

export const api = {
  getHealth: () => request("/api/health"),
  getProducts: (search = "") => {
    const qs = search ? `?search=${encodeURIComponent(search)}` : "";
    return request(`/api/products${qs}`);
  },
  createProduct: (payload) =>
    request("/api/products", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateStock: (id, payload) =>
    request(`/api/products/${id}/stock`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteProduct: (id) =>
    request(`/api/products/${id}`, {
      method: "DELETE",
    }),
  getOrders: () => request("/api/orders"),
  createOrder: (payload) =>
    request("/api/orders", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
