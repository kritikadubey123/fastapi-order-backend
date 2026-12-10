import { useEffect, useState, useCallback } from "react";
import { api } from "./api";

export default function App() {
  const [activeTab, setActiveTab] = useState("store");
  const [products, setProducts] = useState([]);
  const [orders, setOrders] = useState([]);
  const [health, setHealth] = useState(null);
  const [cacheStatus, setCacheStatus] = useState(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState(null);

  // Per-card quick order quantity
  const [qtyMap, setQtyMap] = useState({});
  // Cart items: [{ productId, name, price, quantity }]
  const [cart, setCart] = useState([]);
  const [submitting, setSubmitting] = useState(false);

  // Admin create product form & Admin API Key lock
  const [adminKey, setAdminKey] = useState(
    () => sessionStorage.getItem("adminKey") || ""
  );
  const [adminKeyInput, setAdminKeyInput] = useState("");
  const [adminUnlocked, setAdminUnlocked] = useState(
    () => Boolean(sessionStorage.getItem("adminKey"))
  );
  const [newProduct, setNewProduct] = useState({
    name: "",
    description: "",
    price: "",
    stock: "",
  });

  const showBanner = (type, text, tab = activeTab) => {
    setBanner({ type, text, tab });
  };

  const switchTab = (tab) => {
    setActiveTab(tab);
    setBanner(null);
  };

  const loadHealth = useCallback(async () => {
    try {
      const { data } = await api.getHealth();
      setHealth(data);
    } catch {
      setHealth(null);
    }
  }, []);

  const loadProducts = useCallback(async (query = "") => {
    setLoading(true);
    try {
      const { data, cacheStatus: cache } = await api.getProducts(query);
      setProducts(data);
      setCacheStatus(cache);
    } catch (err) {
      showBanner("error", err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadOrders = useCallback(async () => {
    try {
      const { data } = await api.getOrders();
      setOrders(data);
    } catch (err) {
      showBanner("error", err.message);
    }
  }, []);

  useEffect(() => {
    loadHealth();
    loadProducts();
    loadOrders();
  }, [loadHealth, loadProducts, loadOrders]);

  const handleSearch = (e) => {
    e.preventDefault();
    loadProducts(search);
  };

  const getQty = (id) => Math.max(1, Number(qtyMap[id] || 1));

  const addToCart = (product) => {
    const qty = getQty(product._id);
    setCart((prev) => {
      const existing = prev.find((i) => i.productId === product._id);
      if (existing) {
        return prev.map((i) =>
          i.productId === product._id
            ? { ...i, quantity: i.quantity + qty }
            : i
        );
      }
      return [
        ...prev,
        {
          productId: product._id,
          name: product.name,
          price: product.price,
          quantity: qty,
        },
      ];
    });
    showBanner("success", `Added ${qty} × ${product.name} to cart.`);
  };

  const removeFromCart = (productId) => {
    setCart((prev) => prev.filter((item) => item.productId !== productId));
  };

  const placeCartOrders = async () => {
    if (cart.length === 0) return;
    setSubmitting(true);
    const successes = [];
    const failures = [];

    for (const item of cart) {
      try {
        await api.createOrder({
          productId: item.productId,
          quantity: item.quantity,
        });
        successes.push(`${item.quantity} × ${item.name}`);
      } catch (err) {
        failures.push(`${item.name}: ${err.message}`);
      }
    }

    if (failures.length === 0) {
      setCart([]);
      showBanner("success", `Order confirmed for ${successes.join(", ")}.`);
    } else {
      showBanner(
        "error",
        `Some items failed: ${failures.join(" | ")}${
          successes.length ? ` (Confirmed: ${successes.join(", ")})` : ""
        }`
      );
    }

    await Promise.all([loadProducts(search), loadOrders()]);
    setSubmitting(false);
  };

  const handleQuickOrder = async (product) => {
    const quantity = getQty(product._id);
    setSubmitting(true);
    try {
      await api.createOrder({ productId: product._id, quantity });
      showBanner(
        "success",
        `Order confirmed: ${quantity} × ${product.name}. Stock updated atomically.`
      );
      await Promise.all([loadProducts(search), loadOrders()]);
    } catch (err) {
      showBanner("error", err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnlockAdmin = async (e) => {
    e.preventDefault();
    try {
      await api.verifyAdminKey(adminKeyInput);
      sessionStorage.setItem("adminKey", adminKeyInput);
      setAdminKey(adminKeyInput);
      setAdminKeyInput("");
      setAdminUnlocked(true);
      showBanner("success", "Admin Stock View unlocked.");
    } catch (err) {
      showBanner("error", err.message);
    }
  };

  const handleLockAdmin = () => {
    sessionStorage.removeItem("adminKey");
    setAdminKey("");
    setAdminUnlocked(false);
    showBanner("success", "Admin Stock View locked.");
  };

  const handleCreateProduct = async (e) => {
    e.preventDefault();
    try {
      await api.createProduct(
        {
          name: newProduct.name,
          description: newProduct.description,
          price: Number(newProduct.price),
          stock: parseInt(newProduct.stock, 10),
        },
        adminKey
      );
      setNewProduct({ name: "", description: "", price: "", stock: "" });
      showBanner("success", "Product added to MongoDB inventory.");
      await loadProducts(search);
    } catch (err) {
      showBanner("error", err.message);
    }
  };

  const handleAdjustStock = async (id, delta) => {
    try {
      await api.updateStock(id, { delta }, adminKey);
      showBanner("success", `Stock updated (${delta > 0 ? `+${delta}` : delta}).`);
      await loadProducts(search);
    } catch (err) {
      showBanner("error", err.message);
    }
  };

  const handleDeleteProduct = async (id) => {
    try {
      await api.deleteProduct(id, adminKey);
      showBanner("success", "Product removed.");
      await loadProducts(search);
    } catch (err) {
      showBanner("error", err.message);
    }
  };

  const cartTotal = cart.reduce(
    (sum, item) => sum + item.price * item.quantity,
    0
  );

  const totalUnitsInStock = products.reduce((sum, p) => sum + p.stock, 0);
  const lowOrOutCount = products.filter((p) => p.stock <= 5).length;

  const stockBadge = (stock) => {
    if (stock === 0) return <span className="stock-badge out">Out of stock</span>;
    if (stock <= 5) return <span className="stock-badge low">Low: {stock} left</span>;
    return <span className="stock-badge in">{stock} in stock</span>;
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>Store Inventory &amp; Order Platform</h1>
          <p>MERN Stack + Redis Caching &amp; Rate Limiting · Atomic MongoDB Stock Control</p>
        </div>

        <div className="status-pills">
          <span className={`pill ${health?.mongodb === "connected" ? "ok" : "warn"}`}>
            MongoDB: {health?.mongodb || "checking"}
          </span>
          <span className={`pill ${health?.redis === "connected" ? "ok" : ""}`}>
            Redis: {health?.redis || "checking"}
          </span>
          {cacheStatus && (
            <span className={`pill ${cacheStatus === "HIT" ? "ok" : ""}`}>
              Cache: {cacheStatus}
            </span>
          )}
        </div>
      </header>

      <section className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Catalog Products</div>
          <div className="kpi-value">{products.length}</div>
        </div>
        <div className="kpi-card emerald">
          <div className="kpi-label">Units In Stock</div>
          <div className="kpi-value">{totalUnitsInStock}</div>
        </div>
        <div className="kpi-card amber">
          <div className="kpi-label">Low / Out of Stock</div>
          <div className="kpi-value">{lowOrOutCount}</div>
        </div>
        <div className="kpi-card violet">
          <div className="kpi-label">Orders Placed</div>
          <div className="kpi-value">{orders.length}</div>
        </div>
      </section>

      <nav className="tabs">
        <button
          className={`tab-btn ${activeTab === "store" ? "active" : ""}`}
          onClick={() => switchTab("store")}
        >
          Storefront &amp; Cart ({products.length})
        </button>
        <button
          className={`tab-btn ${activeTab === "orders" ? "active" : ""}`}
          onClick={() => switchTab("orders")}
        >
          Orders ({orders.length})
        </button>
        <button
          className={`tab-btn ${activeTab === "admin" ? "active" : ""}`}
          onClick={() => switchTab("admin")}
        >
          Admin Stock View
        </button>
      </nav>

      {banner && banner.tab === activeTab && (
        <div className={`banner ${banner.type}`}>
          <span>{banner.text}</span>
          <button className="btn btn-secondary" onClick={() => setBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      {activeTab === "store" && (
        <div className="store-layout">
          <div>
            <form className="toolbar" onSubmit={handleSearch}>
              <input
                className="input"
                type="text"
                placeholder="Search products by name or description..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button className="btn btn-primary" type="submit">
                Search
              </button>
              <button
                className="btn btn-secondary"
                type="button"
                onClick={() => {
                  setSearch("");
                  loadProducts("");
                }}
              >
                Reset
              </button>
            </form>

            {loading ? (
              <div className="panel empty">Loading inventory...</div>
            ) : products.length === 0 ? (
              <div className="panel empty">
                No products found. Add products in the Admin Stock View!
              </div>
            ) : (
              <div className="grid">
                {products.map((product) => (
                  <div className="card" key={product._id}>
                    <div className="card-header">
                      <h3>{product.name}</h3>
                      <span className="price">${product.price.toFixed(2)}</span>
                    </div>
                    <p className="desc">
                      {product.description || "No description provided."}
                    </p>
                    <div>{stockBadge(product.stock)}</div>
                    <div className="card-actions">
                      <input
                        className="qty-input"
                        type="number"
                        min="1"
                        max={Math.max(1, product.stock)}
                        value={qtyMap[product._id] ?? 1}
                        onChange={(e) =>
                          setQtyMap((prev) => ({
                            ...prev,
                            [product._id]: e.target.value,
                          }))
                        }
                      />
                      <button
                        className="btn btn-secondary"
                        disabled={product.stock === 0 || submitting}
                        onClick={() => addToCart(product)}
                      >
                        Add to Cart
                      </button>
                      <button
                        className="btn btn-primary"
                        disabled={product.stock === 0 || submitting}
                        onClick={() => handleQuickOrder(product)}
                      >
                        Buy Now
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <aside className="panel cart-panel">
            <h2>Order Cart ({cart.length})</h2>
            {cart.length === 0 ? (
              <p className="empty">Your cart is empty.</p>
            ) : (
              <>
                {cart.map((item) => (
                  <div className="cart-item" key={item.productId}>
                    <div>
                      <strong>{item.name}</strong>
                      <div style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
                        {item.quantity} × ${item.price.toFixed(2)}
                      </div>
                    </div>
                    <button
                      className="btn btn-danger"
                      onClick={() => removeFromCart(item.productId)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <div className="cart-total">
                  <span>Total</span>
                  <span>${cartTotal.toFixed(2)}</span>
                </div>
                <button
                  className="btn btn-primary"
                  style={{ width: "100%" }}
                  disabled={submitting}
                  onClick={placeCartOrders}
                >
                  {submitting ? "Placing Order..." : "Checkout & Deduct Stock"}
                </button>
              </>
            )}
          </aside>
        </div>
      )}

      {activeTab === "orders" && (
        <div className="panel">
          <h2>Recent Orders</h2>
          {orders.length === 0 ? (
            <p className="empty">No orders placed yet.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Order ID</th>
                    <th>Product</th>
                    <th>Qty</th>
                    <th>Total Price</th>
                    <th>Status</th>
                    <th>Placed At</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((order) => (
                    <tr key={order._id}>
                      <td>{order._id.slice(-8)}</td>
                      <td>{order.productName}</td>
                      <td>{order.quantity}</td>
                      <td>${order.totalPrice.toFixed(2)}</td>
                      <td>
                        <span className="stock-badge in">{order.status}</span>
                      </td>
                      <td>{new Date(order.createdAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeTab === "admin" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
          {health?.adminProtected && !adminUnlocked ? (
            <form className="panel" onSubmit={handleUnlockAdmin} style={{ maxWidth: "460px" }}>
              <h2>Admin Authentication Required</h2>
              <p style={{ color: "var(--muted)", marginTop: 0 }}>
                Enter your Admin API Key to add, restock, or delete products.
              </p>
              <div style={{ display: "flex", gap: "10px" }}>
                <input
                  className="input"
                  type="password"
                  required
                  placeholder="Enter Admin API Key"
                  value={adminKeyInput}
                  onChange={(e) => setAdminKeyInput(e.target.value)}
                />
                <button className="btn btn-primary" type="submit">
                  Unlock
                </button>
              </div>
            </form>
          ) : (
            <>
              {health?.adminProtected && (
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button className="btn btn-secondary" onClick={handleLockAdmin}>
                    Lock Admin View
                  </button>
                </div>
              )}
              <form className="panel" onSubmit={handleCreateProduct}>
            <h2>Add New Product</h2>
            <div className="form-grid">
              <input
                className="input"
                required
                placeholder="Product name"
                value={newProduct.name}
                onChange={(e) =>
                  setNewProduct((p) => ({ ...p, name: e.target.value }))
                }
              />
              <input
                className="input"
                type="number"
                step="0.01"
                min="0"
                required
                placeholder="Price ($)"
                value={newProduct.price}
                onChange={(e) =>
                  setNewProduct((p) => ({ ...p, price: e.target.value }))
                }
              />
              <input
                className="input"
                type="number"
                min="0"
                required
                placeholder="Initial stock"
                value={newProduct.stock}
                onChange={(e) =>
                  setNewProduct((p) => ({ ...p, stock: e.target.value }))
                }
              />
            </div>
            <div style={{ display: "flex", gap: "12px" }}>
              <input
                className="input"
                placeholder="Description (optional)"
                value={newProduct.description}
                onChange={(e) =>
                  setNewProduct((p) => ({ ...p, description: e.target.value }))
                }
              />
              <button className="btn btn-primary" type="submit">
                Create Product
              </button>
            </div>
          </form>

          <div className="panel">
            <h2>Admin Stock Control</h2>
            {products.length === 0 ? (
              <p className="empty">No products in inventory.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Price</th>
                      <th>Current Stock</th>
                      <th>Quick Adjust</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {products.map((product) => (
                      <tr key={product._id}>
                        <td>
                          <strong>{product.name}</strong>
                          <div style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
                            {product.description}
                          </div>
                        </td>
                        <td>${product.price.toFixed(2)}</td>
                        <td>{stockBadge(product.stock)}</td>
                        <td>
                          <div className="inline-actions">
                            <button
                              className="btn btn-secondary"
                              disabled={product.stock === 0}
                              onClick={() => handleAdjustStock(product._id, -1)}
                            >
                              -1
                            </button>
                            <button
                              className="btn btn-secondary"
                              onClick={() => handleAdjustStock(product._id, 5)}
                            >
                              +5
                            </button>
                            <button
                              className="btn btn-secondary"
                              onClick={() => handleAdjustStock(product._id, 20)}
                            >
                              +20
                            </button>
                          </div>
                        </td>
                        <td>
                          <button
                            className="btn btn-danger"
                            onClick={() => handleDeleteProduct(product._id)}
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
