(() => {
  "use strict";

  const state = {
    token: localStorage.getItem("grocery_token") || "",
    user: null,
    store: null,
    view: "dashboard",
    products: [],
    categories: [],
    dashboard: null,
    movements: [],
    bills: [],
    users: [],
    reports: null,
    // Filters
    productSearch: "",
    productCategory: "All",
    productAlert: "",
    inventoryTab: "stock", // "stock" | "alerts" | "history"
    inventorySearch: "",
    inventoryAlertFilter: "all",
    reportDate: todayISO(),
    reportMonth: todayISO().slice(0, 7),
    billSearch: "",
    billPaymentFilter: "All",
    // POS Cart
    posSearch: "",
    posCategory: "All",
    cart: [], // { product_id, barcode, name, unit, selling_rate, mrp, gst_percent, stock_qty, qty }
    discountAmount: 0,
    paymentMethod: "Cash",
    cashReceived: "",
    customerName: "",
    customerPhone: "",
    paymentRef: "",
    submittingBill: false,
  };

  function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function esc(str) {
    if (str === null || str === undefined) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatINR(val) {
    const num = Number(val || 0);
    return "₹" + num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function formatQty(val, unit) {
    const num = Number(val || 0);
    const formatted = Number.isInteger(num) ? String(num) : String(Number(num.toFixed(3)));
    return unit ? `${formatted} ${unit}` : formatted;
  }

  function formatDateTime(iso) {
    if (!iso) return "-";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function isAdmin() {
    return state.user && state.user.role === "admin";
  }

  function toast(msg, type = "info") {
    const container = document.getElementById("toast-container");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3400);
  }

  async function api(path, options = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    if (state.token) {
      headers["Authorization"] = `Bearer ${state.token}`;
    }
    const res = await fetch(path, Object.assign({}, options, { headers }));
    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      data = {};
    }
    if (!res.ok) {
      if (res.status === 401 && path !== "/api/login") {
        handleLogout(false);
      }
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  // ---------------- AUTH & SHELL ----------------
  async function boot() {
    bindGlobalEvents();
    document.getElementById("topbar-date").textContent = new Date().toLocaleDateString("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    });

    if (!state.token) {
      showLogin();
      return;
    }
    try {
      const me = await api("/api/me");
      state.user = me.user;
      state.store = me.store;
      onAuthenticated();
    } catch (_) {
      showLogin();
    }
  }

  function switchAuthTab(tab) {
    const isRegister = tab === "register";
    document.getElementById("tab-signin").classList.toggle("active", !isRegister);
    document.getElementById("tab-register").classList.toggle("active", isRegister);
    document.getElementById("login-form").classList.toggle("hidden", isRegister);
    document.getElementById("register-form").classList.toggle("hidden", !isRegister);
    document.getElementById("login-error").classList.add("hidden");
    document.getElementById("register-error").classList.add("hidden");
    if (isRegister) {
      document.getElementById("reg-fullname").focus();
    } else {
      document.getElementById("login-username").focus();
    }
  }

  function showLogin() {
    document.getElementById("app-shell").classList.add("hidden");
    document.getElementById("login-screen").classList.remove("hidden");
    switchAuthTab("signin");
  }

  function onAuthenticated() {
    document.getElementById("login-screen").classList.add("hidden");
    document.getElementById("app-shell").classList.remove("hidden");

    const storeName = (state.store && state.store.name) || "Chotelal Kirana Store";
    document.getElementById("sidebar-store-name").textContent = storeName;
    document.getElementById("user-fullname").textContent = state.user.full_name;
    document.getElementById("user-avatar").textContent = state.user.full_name.charAt(0).toUpperCase();
    document.getElementById("user-role-badge").textContent = isAdmin() ? "Admin (Full Access)" : "Cashier (POS + View)";

    const reportsNav = document.getElementById("nav-reports");
    if (!isAdmin()) {
      reportsNav.classList.add("locked");
      reportsNav.title = "Admin access required";
    } else {
      reportsNav.classList.remove("locked");
      reportsNav.title = "";
    }

    // Default landing view: Dashboard for Admin, Billing for Cashier
    state.view = isAdmin() ? "dashboard" : "billing";
    switchView(state.view);
  }

  async function handleLogout(callApi = true) {
    if (callApi && state.token) {
      try {
        await api("/api/logout", { method: "POST", body: "{}" });
      } catch (_) {}
    }
    state.token = "";
    state.user = null;
    state.cart = [];
    localStorage.removeItem("grocery_token");
    showLogin();
  }

  function bindGlobalEvents() {
    document.getElementById("tab-signin").addEventListener("click", () => switchAuthTab("signin"));
    document.getElementById("tab-register").addEventListener("click", () => switchAuthTab("register"));

    document.getElementById("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const username = document.getElementById("login-username").value.trim();
      const password = document.getElementById("login-password").value;
      const errBox = document.getElementById("login-error");
      errBox.classList.add("hidden");
      try {
        const res = await api("/api/login", {
          method: "POST",
          body: JSON.stringify({ username, password }),
        });
        state.token = res.token;
        state.user = res.user;
        state.store = res.store;
        localStorage.setItem("grocery_token", state.token);
        onAuthenticated();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove("hidden");
      }
    });

    document.getElementById("register-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const full_name = document.getElementById("reg-fullname").value.trim();
      const username = document.getElementById("reg-username").value.trim();
      const password = document.getElementById("reg-password").value;
      const confirm = document.getElementById("reg-confirm").value;
      const errBox = document.getElementById("register-error");
      errBox.classList.add("hidden");
      if (password !== confirm) {
        errBox.textContent = "Passwords do not match.";
        errBox.classList.remove("hidden");
        return;
      }
      try {
        const res = await api("/api/register", {
          method: "POST",
          body: JSON.stringify({ full_name, username, password }),
        });
        state.token = res.token;
        state.user = res.user;
        state.store = res.store;
        localStorage.setItem("grocery_token", state.token);
        document.getElementById("register-form").reset();
        toast(`Welcome, ${res.user.full_name}! Account created.`, "success");
        onAuthenticated();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove("hidden");
      }
    });

    document.getElementById("logout-btn").addEventListener("click", () => handleLogout(true));

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const view = btn.dataset.view;
        closeMobileSidebar();
        switchView(view);
      });
    });

    document.getElementById("quick-qr-btn").addEventListener("click", openSmartQrScanner);

    document.getElementById("quick-bill-btn").addEventListener("click", () => {
      switchView("billing");
    });

    document.getElementById("open-sidebar-btn").addEventListener("click", () => {
      document.getElementById("sidebar").classList.add("open");
      document.getElementById("sidebar-backdrop").classList.remove("hidden");
    });
    document.getElementById("close-sidebar-btn").addEventListener("click", closeMobileSidebar);
    document.getElementById("sidebar-backdrop").addEventListener("click", closeMobileSidebar);

    document.getElementById("modal-close-btn").addEventListener("click", closeModal);
    document.getElementById("modal-overlay").addEventListener("click", (e) => {
      if (e.target === document.getElementById("modal-overlay")) closeModal();
    });

    document.getElementById("scanner-close-btn").addEventListener("click", closeBarcodeScanner);
    document.getElementById("scanner-done-btn").addEventListener("click", closeBarcodeScanner);
    document.getElementById("scanner-overlay").addEventListener("click", (e) => {
      if (e.target === document.getElementById("scanner-overlay")) closeBarcodeScanner();
    });
  }

  function closeMobileSidebar() {
    document.getElementById("sidebar").classList.remove("open");
    document.getElementById("sidebar-backdrop").classList.add("hidden");
  }

  async function switchView(view) {
    if (view === "reports" && !isAdmin()) {
      toast("Reports are restricted to Admin users.", "error");
      return;
    }
    state.view = view;
    document.querySelectorAll(".nav-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === view);
    });

    const meta = {
      dashboard: ["Dashboard", "Live overview of today's sales, bills & stock alerts"],
      billing: ["Billing Counter", "Scan barcode or search items to create a bill"],
      products: ["Products & Rates", isAdmin() ? "Manage items, selling rates, GST & suppliers" : "View product rates, GST & availability (read-only)"],
      inventory: ["Inventory & Stock", isAdmin() ? "Track current stock, receive arrivals & view history" : "View stock levels, alerts & movement history"],
      stock_intake: ["New Stock & Items", "Receive new stock arrivals & add new store items (Owner & Cashier)"],
      reports: ["Sales Reports & Bill History", "Daily/monthly sales, profit, top sellers & receipts"],
      accounts: ["Accounts & Password", isAdmin() ? "Change password, create staff accounts & reset passwords" : "Manage your account password"],
    };
    document.getElementById("page-title").textContent = meta[view][0];
    document.getElementById("page-subtitle").textContent = meta[view][1];

    await loadAndRenderView();
  }

  async function loadAndRenderView() {
    const main = document.getElementById("main-content");
    main.innerHTML = `<div class="card muted">Loading...</div>`;
    try {
      if (state.view === "dashboard") {
        const [dash, prodRes] = await Promise.all([api("/api/dashboard"), api("/api/products")]);
        state.dashboard = dash;
        state.products = prodRes.products;
        state.categories = prodRes.categories;
        renderDashboard();
      } else if (state.view === "billing") {
        const [prodRes, billsRes] = await Promise.all([
          api("/api/products"),
          api(`/api/bills?date=${encodeURIComponent(todayISO())}`),
        ]);
        state.products = prodRes.products;
        state.categories = prodRes.categories;
        state.bills = billsRes.bills;
        syncCartWithLatestStock();
        renderBilling();
      } else if (state.view === "products") {
        const prodRes = await api("/api/products");
        state.products = prodRes.products;
        state.categories = prodRes.categories;
        renderProducts();
      } else if (state.view === "inventory") {
        const [prodRes, movRes] = await Promise.all([
          api("/api/products"),
          api("/api/inventory/movements?limit=150"),
        ]);
        state.products = prodRes.products;
        state.categories = prodRes.categories;
        state.movements = movRes.movements;
        renderInventory();
      } else if (state.view === "stock_intake") {
        const [prodRes, movRes] = await Promise.all([
          api("/api/products"),
          api("/api/inventory/movements?limit=50"),
        ]);
        state.products = prodRes.products;
        state.categories = prodRes.categories;
        state.movements = movRes.movements;
        renderStockIntake();
      } else if (state.view === "reports") {
        const [repRes, billsRes] = await Promise.all([
          api(`/api/reports?date=${encodeURIComponent(state.reportDate)}&month=${encodeURIComponent(state.reportMonth)}`),
          api(`/api/bills?month=${encodeURIComponent(state.reportMonth)}`),
        ]);
        state.reports = repRes;
        state.bills = billsRes.bills;
        renderReports();
      } else if (state.view === "accounts") {
        if (isAdmin()) {
          const usersRes = await api("/api/users");
          state.users = usersRes.users;
        } else {
          state.users = [];
        }
        renderAccounts();
      }
    } catch (err) {
      main.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
    }
  }

  // ---------------- DASHBOARD ----------------
  function renderDashboard() {
    const d = state.dashboard;
    const today = d.today;
    const counts = d.counts;
    const alertsCount = counts.low_stock + counts.out_of_stock + counts.expiring_soon;

    const thirdKpi = isAdmin()
      ? `<div class="kpi-card">
           <span class="kpi-label">Today's Profit</span>
           <span class="kpi-value money" style="color:var(--primary)">${formatINR(today.profit_total)}</span>
           <span class="kpi-sub">GST collected: ${formatINR(today.gst_total)}</span>
         </div>`
      : `<div class="kpi-card">
           <span class="kpi-label">Today's GST Collected</span>
           <span class="kpi-value money">${formatINR(today.gst_total)}</span>
           <span class="kpi-sub">Cashier counter summary</span>
         </div>`;

    const lowAndOut = [...d.alerts.out_of_stock, ...d.alerts.low_stock];

    document.getElementById("main-content").innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">Today's Sales</span>
          <span class="kpi-value money">${formatINR(today.sales_total)}</span>
          <span class="kpi-sub">${esc(today.date)}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Bills Generated Today</span>
          <span class="kpi-value num">${today.bills_count}</span>
          <span class="kpi-sub">Click "+ New Bill" to start billing</span>
        </div>
        ${thirdKpi}
        <div class="kpi-card">
          <span class="kpi-label">Stock & Expiry Alerts</span>
          <span class="kpi-value num" style="color:${alertsCount > 0 ? "var(--amber)" : "var(--primary)"}">${alertsCount}</span>
          <span class="kpi-sub">${counts.out_of_stock} out · ${counts.low_stock} low · ${counts.expiring_soon} expiring</span>
        </div>
      </div>

      <div class="split-2">
        <div class="card">
          <div class="card-header">
            <h3>Low & Out-of-Stock Items</h3>
            <button class="btn btn-outline btn-xs" id="dash-go-inv">Manage Inventory</button>
          </div>
          ${
            lowAndOut.length === 0
              ? `<p class="muted">All items are well stocked.</p>`
              : `<div class="table-wrap">
                   <table>
                     <thead><tr><th>Product</th><th>Stock</th><th>Status</th>${isAdmin() ? `<th class="text-right">Action</th>` : ""}</tr></thead>
                     <tbody>
                       ${lowAndOut
                         .map(
                           (p) => `
                         <tr>
                           <td><strong>${esc(p.name)}</strong><div class="muted small">${esc(p.supplier)}</div></td>
                           <td class="num">${formatQty(p.stock_qty, p.unit)}</td>
                           <td>${stockBadge(p)}</td>
                           ${
                             isAdmin()
                               ? `<td class="text-right"><button class="btn btn-soft btn-xs dash-restock-btn" data-id="${p.id}">+ Stock</button></td>`
                               : ""
                           }
                         </tr>`
                         )
                         .join("")}
                     </tbody>
                   </table>
                 </div>`
          }
        </div>

        <div class="card">
          <div class="card-header">
            <h3>Expiring Soon (≤ 30 Days)</h3>
            <span class="badge badge-amber">${counts.expiring_soon} items</span>
          </div>
          ${
            d.alerts.expiring_soon.length === 0
              ? `<p class="muted">No items expiring within the next 30 days.</p>`
              : `<div class="table-wrap">
                   <table>
                     <thead><tr><th>Product</th><th>Expiry Date</th><th>Status</th><th>Stock</th></tr></thead>
                     <tbody>
                       ${d.alerts.expiring_soon
                         .map(
                           (p) => `
                         <tr>
                           <td><strong>${esc(p.name)}</strong></td>
                           <td class="num">${esc(p.expiry_date)}</td>
                           <td>${expiryBadge(p)}</td>
                           <td class="num">${formatQty(p.stock_qty, p.unit)}</td>
                         </tr>`
                         )
                         .join("")}
                     </tbody>
                   </table>
                 </div>`
          }
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Recent Bills</h3>
          <button class="btn btn-primary btn-sm" id="dash-new-bill">+ Create New Bill</button>
        </div>
        ${
          d.recent_bills.length === 0
            ? `<p class="muted">No bills recorded yet.</p>`
            : `<div class="table-wrap">
                 <table>
                   <thead>
                     <tr>
                       <th>Bill No</th>
                       <th>Date & Time</th>
                       <th>Cashier</th>
                       <th>Payment</th>
                       <th class="text-right">Total</th>
                       <th class="text-right">Receipt</th>
                     </tr>
                   </thead>
                   <tbody>
                     ${d.recent_bills
                       .map(
                         (b) => `
                       <tr>
                         <td><strong>${esc(b.bill_no)}</strong></td>
                         <td class="small">${formatDateTime(b.created_at)}</td>
                         <td>${esc(b.cashier_name)}</td>
                         <td><span class="badge badge-blue">${esc(b.payment_method)}</span>${b.customer_name ? ` <span class="small muted">(${esc(b.customer_name)})</span>` : ""}</td>
                         <td class="text-right money"><strong>${formatINR(b.grand_total)}</strong></td>
                         <td class="text-right"><button class="btn btn-outline btn-xs view-receipt-btn" data-id="${b.id}">View / Print</button></td>
                       </tr>`
                       )
                       .join("")}
                   </tbody>
                 </table>
               </div>`
        }
      </div>
    `;

    document.getElementById("dash-go-inv").addEventListener("click", () => switchView("inventory"));
    document.getElementById("dash-new-bill").addEventListener("click", () => switchView("billing"));
    document.querySelectorAll(".dash-restock-btn").forEach((btn) => {
      btn.addEventListener("click", () => openAddStockModal(Number(btn.dataset.id)));
    });
    document.querySelectorAll(".view-receipt-btn").forEach((btn) => {
      btn.addEventListener("click", () => openReceiptModal(Number(btn.dataset.id)));
    });
  }

  // ---------------- BILLING POS ----------------
  function syncCartWithLatestStock() {
    const byId = new Map(state.products.map((p) => [p.id, p]));
    state.cart = state.cart
      .filter((item) => byId.has(item.product_id))
      .map((item) => {
        const p = byId.get(item.product_id);
        return Object.assign({}, item, {
          name: p.name,
          barcode: p.barcode,
          unit: p.unit,
          selling_rate: p.selling_rate,
          mrp: p.mrp,
          gst_percent: p.gst_percent,
          stock_qty: p.stock_qty,
        });
      });
  }

  function computeBillTotals() {
    let subtotal = 0;
    let gstTotal = 0;
    let stockError = null;

    const lines = state.cart.map((item) => {
      const qty = Number(item.qty) || 0;
      const lineSub = round2(item.selling_rate * qty);
      const lineGst = round2(lineSub * (item.gst_percent / 100));
      const lineTotal = round2(lineSub + lineGst);
      subtotal += lineSub;
      gstTotal += lineGst;
      if (qty <= 0) {
        stockError = `Enter a valid quantity for ${item.name}.`;
      } else if (qty > item.stock_qty + 1e-9) {
        stockError = `Only ${formatQty(item.stock_qty, item.unit)} of ${item.name} available in stock.`;
      }
      return { item, qty, lineSub, lineGst, lineTotal };
    });

    subtotal = round2(subtotal);
    gstTotal = round2(gstTotal);
    const gross = round2(subtotal + gstTotal);
    const discount = Math.max(0, Number(state.discountAmount) || 0);
    if (discount > gross) {
      stockError = `Discount (${formatINR(discount)}) cannot exceed total (${formatINR(gross)}).`;
    }
    const grandTotal = round2(Math.max(0, gross - discount));

    let changeAmount = 0;
    let cashShort = false;
    if (state.paymentMethod === "Cash") {
      const cashVal = state.cashReceived === "" ? grandTotal : Number(state.cashReceived);
      if (Number.isNaN(cashVal) || cashVal + 1e-9 < grandTotal) {
        cashShort = true;
        changeAmount = round2((Number.isNaN(cashVal) ? 0 : cashVal) - grandTotal);
      } else {
        changeAmount = round2(cashVal - grandTotal);
      }
    }

    return { lines, subtotal, gstTotal, discount, grandTotal, changeAmount, cashShort, stockError };
  }

  function round2(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function addProductToCart(product, addQty = 1) {
    if (product.stock_qty <= 0) {
      toast(`${product.name} is out of stock.`, "error");
      return;
    }
    const existing = state.cart.find((c) => c.product_id === product.id);
    if (existing) {
      const nextQty = Number((existing.qty + addQty).toFixed(3));
      if (nextQty > product.stock_qty + 1e-9) {
        toast(`Only ${formatQty(product.stock_qty, product.unit)} available for ${product.name}.`, "error");
        return;
      }
      existing.qty = nextQty;
    } else {
      const initialQty = Math.min(addQty, product.stock_qty);
      state.cart.push({
        product_id: product.id,
        barcode: product.barcode,
        name: product.name,
        unit: product.unit,
        selling_rate: product.selling_rate,
        mrp: product.mrp,
        gst_percent: product.gst_percent,
        stock_qty: product.stock_qty,
        qty: Number(initialQty.toFixed(3)),
      });
    }
    renderBillingCartAndSummary();
  }

  function renderBilling() {
    const categories = ["All", ...state.categories];
    document.getElementById("main-content").innerHTML = `
      <div class="pos-layout">
        <div class="form-stack">
          <div class="card">
            <div class="card-header">
              <h3>1. Search or Scan Item</h3>
              <span class="small muted">Press Enter on barcode to add directly</span>
            </div>
            <div class="pos-search-bar">
              <input id="pos-search-input" type="text" placeholder="Type product name, QR code, barcode or ID (e.g. Rice or 890100100101)..." value="${esc(state.posSearch)}" autocomplete="off" />
              <button type="button" id="pos-scan-btn" class="btn btn-soft" title="Scan QR code or barcode with camera, image, or USB scanner">📷 Scan QR / Barcode</button>
              <select id="pos-cat-select" class="filter-select">
                ${categories.map((c) => `<option value="${esc(c)}" ${c === state.posCategory ? "selected" : ""}>${esc(c)}</option>`).join("")}
              </select>
            </div>
            <div id="pos-quick-grid" class="pos-quick-grid"></div>
          </div>

          <div class="card">
            <div class="card-header">
              <h3>2. Current Bill Items</h3>
              <button id="pos-clear-cart" class="btn btn-outline btn-xs">Clear Bill</button>
            </div>
            <div id="pos-cart-container"></div>
          </div>

          <div class="card">
            <div class="card-header">
              <h3>Today's Bills (Quick Reprint)</h3>
              <span id="pos-today-bills-count" class="badge badge-gray">${state.bills.length} bills</span>
            </div>
            <div id="pos-today-bills"></div>
          </div>
        </div>

        <div class="card bill-summary-card">
          <div class="card-header">
            <h3>3. Payment & Total</h3>
          </div>
          <div id="pos-summary-body"></div>
        </div>
      </div>
    `;

    const searchInput = document.getElementById("pos-search-input");
    searchInput.addEventListener("input", (e) => {
      state.posSearch = e.target.value;
      renderPosQuickGrid();
    });
    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const q = state.posSearch.trim().toLowerCase();
        if (!q) return;
        const exact = state.products.find(
          (p) => p.barcode.toLowerCase() === q || String(p.id) === q
        );
        const matches = exact ? [exact] : getFilteredPosProducts();
        if (matches.length >= 1) {
          addProductToCart(matches[0], 1);
          state.posSearch = "";
          searchInput.value = "";
          renderPosQuickGrid();
        } else {
          toast("No matching product found.", "error");
        }
      }
    });

    document.getElementById("pos-cat-select").addEventListener("change", (e) => {
      state.posCategory = e.target.value;
      renderPosQuickGrid();
    });

    document.getElementById("pos-scan-btn").addEventListener("click", () => {
      openBarcodeScanner({
        title: "Scan QR Code or Barcode (Billing)",
        continuous: true,
        onScan: (code) => {
          const match = findProductFromScan(code);
          if (match) {
            addProductToCart(match, 1);
            toast(`Scanned & added: ${match.name}`, "success");
            return true;
          }
          toast(`No product found for code "${code}".`, "error");
          return false;
        },
      });
    });

    document.getElementById("pos-clear-cart").addEventListener("click", () => {
      state.cart = [];
      state.discountAmount = 0;
      state.cashReceived = "";
      state.customerName = "";
      state.customerPhone = "";
      state.paymentRef = "";
      renderBillingCartAndSummary();
    });

    renderPosQuickGrid();
    renderBillingCartAndSummary();
    renderPosTodayBills();
    searchInput.focus();
  }

  function getFilteredPosProducts() {
    const q = state.posSearch.trim().toLowerCase();
    return state.products.filter((p) => {
      if (state.posCategory !== "All" && p.category !== state.posCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q) ||
        String(p.id) === q
      );
    });
  }

  function renderPosQuickGrid() {
    const grid = document.getElementById("pos-quick-grid");
    if (!grid) return;
    const list = getFilteredPosProducts();
    if (list.length === 0) {
      grid.innerHTML = `<p class="muted">No products match your search.</p>`;
      return;
    }
    grid.innerHTML = list
      .map((p) => {
        const disabled = p.stock_qty <= 0 ? "disabled" : "";
        const stockTxt = p.stock_qty <= 0 ? "Out of stock" : `${formatQty(p.stock_qty, p.unit)} left`;
        const stockColor = p.stock_status === "out_of_stock" ? "var(--danger)" : p.stock_status === "low_stock" ? "var(--amber)" : "var(--primary)";
        return `
          <button type="button" class="quick-product-card" data-pid="${p.id}" ${disabled}>
            <span class="qp-name">${esc(p.name)}</span>
            <div class="qp-meta">
              <strong class="money">${formatINR(p.selling_rate)} / ${esc(p.unit)}</strong>
              <span style="color:${stockColor};font-weight:600">${esc(stockTxt)}</span>
            </div>
            <span class="small muted">#${esc(p.barcode)}${p.gst_percent > 0 ? ` · GST ${p.gst_percent}%` : ""}</span>
          </button>
        `;
      })
      .join("");

    grid.querySelectorAll(".quick-product-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = Number(btn.dataset.pid);
        const prod = state.products.find((x) => x.id === pid);
        if (prod) addProductToCart(prod, 1);
      });
    });
  }

  function renderBillingCartAndSummary() {
    renderPosCartTable();
    renderPosSummary();
  }

  function renderPosCartTable() {
    const container = document.getElementById("pos-cart-container");
    if (!container) return;
    if (state.cart.length === 0) {
      container.innerHTML = `<p class="muted">No items added yet. Tap or search a product above to begin billing.</p>`;
      return;
    }
    container.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th>Qty (Decimals OK)</th>
              <th class="text-right">Rate</th>
              <th class="text-right">GST</th>
              <th class="text-right">Total</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${state.cart
              .map((item, idx) => {
                const qty = Number(item.qty) || 0;
                const invalid = qty <= 0 || qty > item.stock_qty + 1e-9;
                const sub = round2(item.selling_rate * qty);
                const gst = round2(sub * (item.gst_percent / 100));
                const tot = round2(sub + gst);
                return `
                  <tr>
                    <td>
                      <strong>${esc(item.name)}</strong>
                      <div class="small ${invalid ? "alert-danger" : "muted"}" style="padding:0;border:none;background:none;">
                        Avail: ${formatQty(item.stock_qty, item.unit)}
                      </div>
                    </td>
                    <td>
                      <div class="qty-control">
                        <button type="button" class="btn btn-outline btn-xs cart-dec" data-idx="${idx}">-</button>
                        <input type="number" step="any" min="0.01" class="qty-input ${invalid ? "invalid" : ""}" data-idx="${idx}" value="${esc(item.qty)}" />
                        <button type="button" class="btn btn-outline btn-xs cart-inc" data-idx="${idx}">+</button>
                        <span class="small muted">${esc(item.unit)}</span>
                      </div>
                    </td>
                    <td class="text-right money">${formatINR(item.selling_rate)}</td>
                    <td class="text-right small num">${item.gst_percent}%<div class="muted">${formatINR(gst)}</div></td>
                    <td class="text-right money"><strong class="cart-line-total" data-idx="${idx}">${formatINR(tot)}</strong></td>
                    <td class="text-right"><button type="button" class="btn btn-outline btn-xs cart-del" data-idx="${idx}" title="Remove">✕</button></td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;

    container.querySelectorAll(".qty-input").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const idx = Number(e.target.dataset.idx);
        const val = parseFloat(e.target.value);
        state.cart[idx].qty = Number.isNaN(val) ? 0 : val;
        const item = state.cart[idx];
        const invalid = item.qty <= 0 || item.qty > item.stock_qty + 1e-9;
        e.target.classList.toggle("invalid", invalid);
        const sub = round2(item.selling_rate * item.qty);
        const gst = round2(sub * (item.gst_percent / 100));
        const totEl = container.querySelector(`.cart-line-total[data-idx="${idx}"]`);
        if (totEl) totEl.textContent = formatINR(round2(sub + gst));
        updatePosTotalsDOM();
      });
    });

    container.querySelectorAll(".cart-dec").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        const step = state.cart[idx].unit === "kg" || state.cart[idx].unit === "litre" ? 0.5 : 1;
        const next = Number((state.cart[idx].qty - step).toFixed(3));
        if (next <= 0) {
          state.cart.splice(idx, 1);
        } else {
          state.cart[idx].qty = next;
        }
        renderBillingCartAndSummary();
      });
    });

    container.querySelectorAll(".cart-inc").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        const item = state.cart[idx];
        const step = item.unit === "kg" || item.unit === "litre" ? 0.5 : 1;
        const next = Number((item.qty + step).toFixed(3));
        if (next > item.stock_qty + 1e-9) {
          toast(`Maximum available stock is ${formatQty(item.stock_qty, item.unit)}.`, "error");
          return;
        }
        item.qty = next;
        renderBillingCartAndSummary();
      });
    });

    container.querySelectorAll(".cart-del").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        state.cart.splice(idx, 1);
        renderBillingCartAndSummary();
      });
    });
  }

  function renderPosSummary() {
    const box = document.getElementById("pos-summary-body");
    if (!box) return;
    const modes = ["Cash", "UPI", "Card", "Credit"];
    box.innerHTML = `
      <div class="summary-lines">
        <div class="summary-row"><span>Items Subtotal</span><strong class="money" id="sum-subtotal">₹0.00</strong></div>
        <div class="summary-row"><span>GST Total</span><strong class="money" id="sum-gst">₹0.00</strong></div>
        <div class="summary-row">
          <label for="pos-discount-input" style="margin:0">Discount (₹)</label>
          <input id="pos-discount-input" type="number" step="any" min="0" style="width:110px;text-align:right" value="${esc(state.discountAmount)}" />
        </div>
        <div class="summary-row grand"><span>Grand Total</span><span class="money" id="sum-grand">₹0.00</span></div>
      </div>

      <label>Payment Mode</label>
      <div class="payment-modes">
        ${modes
          .map(
            (m) => `
          <button type="button" class="pay-mode-btn ${state.paymentMethod === m ? "active" : ""}" data-mode="${m}">
            ${m === "Credit" ? "Credit (Udhaar)" : m === "UPI" ? "UPI / Online" : m}
          </button>`
          )
          .join("")}
      </div>

      <div id="pos-payment-extra"></div>
      <div id="pos-error-box" class="alert alert-danger hidden" style="margin-top:10px"></div>

      <button type="button" id="pos-save-bill-btn" class="btn btn-primary btn-lg btn-block" style="margin-top:14px">
        Save Bill & Print Receipt
      </button>
    `;

    document.getElementById("pos-discount-input").addEventListener("input", (e) => {
      const val = parseFloat(e.target.value);
      state.discountAmount = Number.isNaN(val) ? 0 : Math.max(0, val);
      updatePosTotalsDOM();
    });

    box.querySelectorAll(".pay-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.paymentMethod = btn.dataset.mode;
        renderPosSummary();
      });
    });

    renderPosPaymentExtra();
    updatePosTotalsDOM();

    document.getElementById("pos-save-bill-btn").addEventListener("click", submitCurrentBill);
  }

  function renderPosPaymentExtra() {
    const extra = document.getElementById("pos-payment-extra");
    if (!extra) return;
    if (state.paymentMethod === "Cash") {
      extra.innerHTML = `
        <div class="field">
          <label for="pos-cash-received">Cash Received (₹) <span class="muted small">(Leave blank for exact cash)</span></label>
          <input id="pos-cash-received" type="number" step="any" min="0" placeholder="Enter cash given by customer" value="${esc(state.cashReceived)}" />
          <div class="quick-cash-row">
            <button type="button" class="btn btn-outline btn-xs cash-chip" data-val="exact">Exact</button>
            <button type="button" class="btn btn-outline btn-xs cash-chip" data-val="100">₹100</button>
            <button type="button" class="btn btn-outline btn-xs cash-chip" data-val="200">₹200</button>
            <button type="button" class="btn btn-outline btn-xs cash-chip" data-val="500">₹500</button>
            <button type="button" class="btn btn-outline btn-xs cash-chip" data-val="2000">₹2000</button>
          </div>
          <div id="pos-change-box" class="change-box">
            <span>Change to Return</span>
            <span class="money" id="pos-change-amt">₹0.00</span>
          </div>
        </div>
      `;
      const cashInp = document.getElementById("pos-cash-received");
      cashInp.addEventListener("input", (e) => {
        state.cashReceived = e.target.value;
        updatePosTotalsDOM();
      });
      extra.querySelectorAll(".cash-chip").forEach((chip) => {
        chip.addEventListener("click", () => {
          const t = computeBillTotals();
          state.cashReceived = chip.dataset.val === "exact" ? String(t.grandTotal) : chip.dataset.val;
          cashInp.value = state.cashReceived;
          updatePosTotalsDOM();
        });
      });
    } else if (state.paymentMethod === "Credit") {
      extra.innerHTML = `
        <div class="form-stack">
          <div class="field">
            <label for="pos-cust-name">Customer Name (Required for Udhaar) *</label>
            <input id="pos-cust-name" type="text" placeholder="e.g. Ramesh Verma" value="${esc(state.customerName)}" />
          </div>
          <div class="field">
            <label for="pos-cust-phone">Customer Phone</label>
            <input id="pos-cust-phone" type="text" placeholder="e.g. 9876543210" value="${esc(state.customerPhone)}" />
          </div>
        </div>
      `;
      document.getElementById("pos-cust-name").addEventListener("input", (e) => {
        state.customerName = e.target.value;
      });
      document.getElementById("pos-cust-phone").addEventListener("input", (e) => {
        state.customerPhone = e.target.value;
      });
    } else if (state.paymentMethod === "UPI") {
      const store = state.store || { name: "Chotelal Kirana Store", upi_id: "chotelalkirana@upi" };
      const upiId = store.upi_id || "chotelalkirana@upi";
      extra.innerHTML = `
        <div class="upi-qr-card" id="pos-upi-qr-box">
          <div style="font-weight:700;color:var(--primary-hover)">Customer Scan & Pay (GPay / PhonePe / Paytm)</div>
          <div class="upi-qr-svg-wrap" id="pos-upi-qr-svg"></div>
          <div class="money" style="font-size:1.15rem;font-weight:800" id="pos-upi-amount">₹0.00</div>
          <div class="small muted">UPI ID: <strong class="num">${esc(upiId)}</strong></div>
          <button type="button" class="btn btn-outline btn-xs" id="pos-enlarge-qr-btn">🔍 Enlarge QR for Customer</button>
        </div>
        <div class="field">
          <label for="pos-pay-ref">UPI Transaction / UTR Ref No. (Optional)</label>
          <input id="pos-pay-ref" type="text" placeholder="e.g. 432198765432" value="${esc(state.paymentRef)}" />
        </div>
      `;
      document.getElementById("pos-pay-ref").addEventListener("input", (e) => {
        state.paymentRef = e.target.value;
      });
      document.getElementById("pos-enlarge-qr-btn").addEventListener("click", openCustomerUpiQrModal);
    } else {
      extra.innerHTML = `
        <div class="field">
          <label for="pos-pay-ref">${esc(state.paymentMethod)} Transaction / Ref No. (Optional)</label>
          <input id="pos-pay-ref" type="text" placeholder="Last 4 digits or approval ref" value="${esc(state.paymentRef)}" />
        </div>
      `;
      document.getElementById("pos-pay-ref").addEventListener("input", (e) => {
        state.paymentRef = e.target.value;
      });
    }
  }

  function buildUpiPaymentUri(amount) {
    const store = state.store || { name: "Chotelal Kirana Store", upi_id: "chotelalkirana@upi" };
    const upiId = (store.upi_id || "chotelalkirana@upi").trim();
    const storeName = (store.name || "Chotelal Kirana Store").trim();
    const amtStr = Number(amount || 0).toFixed(2);
    const params = new URLSearchParams({
      pa: upiId,
      pn: storeName,
      cu: "INR",
      tn: `Bill payment at ${storeName}`,
    });
    if (Number(amount || 0) > 0) {
      params.set("am", amtStr);
    }
    return `upi://pay?${params.toString()}`;
  }

  function renderQrSvgString(text, size = 180) {
    if (window.ZXing && typeof window.ZXing.BrowserQRCodeSvgWriter === "function") {
      try {
        const writer = new window.ZXing.BrowserQRCodeSvgWriter();
        return writer.write(text, size, size).outerHTML;
      } catch (_) {}
    }
    return `<div class="alert alert-warning small">QR generator loading...</div>`;
  }

  function openCustomerUpiQrModal() {
    const t = computeBillTotals();
    if (t.grandTotal <= 0) {
      toast("Add items to the bill first to generate a payment QR.", "error");
      return;
    }
    const store = state.store || { name: "Chotelal Kirana Store", upi_id: "chotelalkirana@upi" };
    const upiUri = buildUpiPaymentUri(t.grandTotal);
    const svg = renderQrSvgString(upiUri, 240);

    openModal(
      `Online UPI Payment — ${formatINR(t.grandTotal)}`,
      `
      <div class="qr-label-card">
        <strong style="font-size:1.1rem">${esc(store.name)}</strong>
        <div class="money" style="font-size:1.5rem;font-weight:800;color:var(--primary-hover)">Pay ${formatINR(t.grandTotal)}</div>
        <div class="upi-qr-svg-wrap upi-qr-large">${svg}</div>
        <div class="small muted">Scan with Google Pay, PhonePe, Paytm, or BHIM</div>
        <code class="num" style="font-size:0.92rem">${esc(store.upi_id || "chotelalkirana@upi")}</code>
      </div>
      <div class="field" style="margin-top:14px">
        <label for="modal-upi-ref">UPI / UTR Reference (Optional)</label>
        <input id="modal-upi-ref" type="text" placeholder="Enter last 4-12 digits after customer pays" value="${esc(state.paymentRef)}" />
      </div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:14px">
        <button type="button" class="btn btn-outline" id="upi-modal-cancel">Back</button>
        <button type="button" class="btn btn-primary" id="upi-modal-confirm">Payment Received — Save & Print Bill</button>
      </div>
      `
    );

    document.getElementById("modal-upi-ref").addEventListener("input", (e) => {
      state.paymentRef = e.target.value;
      const inlineRef = document.getElementById("pos-pay-ref");
      if (inlineRef) inlineRef.value = state.paymentRef;
    });
    document.getElementById("upi-modal-cancel").addEventListener("click", closeModal);
    document.getElementById("upi-modal-confirm").addEventListener("click", async () => {
      closeModal();
      await submitCurrentBill();
    });
  }

  function updatePosTotalsDOM() {
    const t = computeBillTotals();
    const subEl = document.getElementById("sum-subtotal");
    const gstEl = document.getElementById("sum-gst");
    const grandEl = document.getElementById("sum-grand");
    if (subEl) subEl.textContent = formatINR(t.subtotal);
    if (gstEl) gstEl.textContent = formatINR(t.gstTotal);
    if (grandEl) grandEl.textContent = formatINR(t.grandTotal);

    const changeBox = document.getElementById("pos-change-box");
    const changeAmt = document.getElementById("pos-change-amt");
    if (changeBox && changeAmt) {
      changeBox.classList.toggle("short", t.cashShort);
      changeBox.querySelector("span").textContent = t.cashShort ? "Cash Short By" : "Change to Return";
      changeAmt.textContent = formatINR(Math.abs(t.changeAmount));
    }

    const upiQrEl = document.getElementById("pos-upi-qr-svg");
    const upiAmtEl = document.getElementById("pos-upi-amount");
    if (upiQrEl && upiAmtEl) {
      upiAmtEl.textContent = t.grandTotal > 0 ? `Pay ${formatINR(t.grandTotal)}` : "Add items to generate QR";
      if (t.grandTotal > 0) {
        upiQrEl.innerHTML = renderQrSvgString(buildUpiPaymentUri(t.grandTotal), 170);
        upiQrEl.classList.remove("hidden");
      } else {
        upiQrEl.innerHTML = "";
        upiQrEl.classList.add("hidden");
      }
      const enlargeBtn = document.getElementById("pos-enlarge-qr-btn");
      if (enlargeBtn) enlargeBtn.disabled = t.grandTotal <= 0;
    }

    const errBox = document.getElementById("pos-error-box");
    const saveBtn = document.getElementById("pos-save-bill-btn");
    if (errBox && saveBtn) {
      if (t.stockError) {
        errBox.textContent = t.stockError;
        errBox.classList.remove("hidden");
      } else {
        errBox.classList.add("hidden");
      }
      saveBtn.disabled = state.submittingBill || state.cart.length === 0 || Boolean(t.stockError) || t.cashShort;
    }
  }

  async function submitCurrentBill() {
    const t = computeBillTotals();
    if (state.cart.length === 0) {
      toast("Add at least one item to the bill.", "error");
      return;
    }
    if (t.stockError) {
      toast(t.stockError, "error");
      return;
    }
    if (state.paymentMethod === "Credit" && !state.customerName.trim()) {
      toast("Please enter the customer name for Credit (udhaar).", "error");
      return;
    }

    state.submittingBill = true;
    updatePosTotalsDOM();
    try {
      const payload = {
        items: state.cart.map((c) => ({ product_id: c.product_id, qty: Number(c.qty) })),
        discount_amount: t.discount,
        payment_method: state.paymentMethod,
        cash_received: state.paymentMethod === "Cash" ? (state.cashReceived === "" ? t.grandTotal : Number(state.cashReceived)) : null,
        customer_name: state.customerName.trim() || null,
        customer_phone: state.customerPhone.trim() || null,
        payment_ref: state.paymentRef.trim() || null,
      };
      const res = await api("/api/bills", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      toast(`Bill ${res.bill.bill_no} saved!`, "success");
      state.cart = [];
      state.discountAmount = 0;
      state.cashReceived = "";
      state.customerName = "";
      state.customerPhone = "";
      state.paymentRef = "";

      const [prodRes, billsRes] = await Promise.all([
        api("/api/products"),
        api(`/api/bills?date=${encodeURIComponent(todayISO())}`),
      ]);
      state.products = prodRes.products;
      state.categories = prodRes.categories;
      state.bills = billsRes.bills;
      renderPosQuickGrid();
      renderBillingCartAndSummary();
      renderPosTodayBills();
      showReceiptModal(res.bill);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      state.submittingBill = false;
      updatePosTotalsDOM();
    }
  }

  function renderPosTodayBills() {
    const countBadge = document.getElementById("pos-today-bills-count");
    if (countBadge) {
      countBadge.textContent = `${state.bills.length} ${state.bills.length === 1 ? "bill" : "bills"}`;
    }
    const container = document.getElementById("pos-today-bills");
    if (!container) return;
    if (state.bills.length === 0) {
      container.innerHTML = `<p class="muted">No bills created today yet.</p>`;
      return;
    }
    container.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead><tr><th>Bill No</th><th>Time</th><th>Payment</th><th class="text-right">Amount</th><th class="text-right">Receipt</th></tr></thead>
          <tbody>
            ${state.bills
              .slice(0, 8)
              .map(
                (b) => `
              <tr>
                <td><strong>${esc(b.bill_no)}</strong></td>
                <td class="small">${formatDateTime(b.created_at)}</td>
                <td><span class="badge badge-blue">${esc(b.payment_method)}</span></td>
                <td class="text-right money">${formatINR(b.grand_total)}</td>
                <td class="text-right"><button class="btn btn-outline btn-xs pos-reprint-btn" data-id="${b.id}">Print</button></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;
    container.querySelectorAll(".pos-reprint-btn").forEach((btn) => {
      btn.addEventListener("click", () => openReceiptModal(Number(btn.dataset.id)));
    });
  }

  // ---------------- PRODUCTS ----------------
  function renderProducts() {
    const cats = ["All", ...state.categories];
    const filtered = state.products.filter((p) => {
      const q = state.productSearch.trim().toLowerCase();
      if (q && !p.name.toLowerCase().includes(q) && !p.barcode.toLowerCase().includes(q) && String(p.id) !== q) {
        return false;
      }
      if (state.productCategory !== "All" && p.category !== state.productCategory) return false;
      if (state.productAlert === "low" && p.stock_status !== "low_stock") return false;
      if (state.productAlert === "out" && p.stock_status !== "out_of_stock") return false;
      if (state.productAlert === "expiring" && !["expiring_soon", "expired"].includes(p.expiry_status)) return false;
      return true;
    });

    document.getElementById("main-content").innerHTML = `
      ${
        !isAdmin()
          ? `<div class="alert alert-info">View-only mode: Cashiers can check rates, GST and stock, while Admin manages product edits.</div>`
          : ""
      }
      <div class="card">
        <div class="toolbar" style="margin-bottom:14px">
          <div class="toolbar-filters">
            <input id="prod-search" class="search-input" type="text" placeholder="Search name, barcode or ID..." value="${esc(state.productSearch)}" />
            <button type="button" id="prod-scan-btn" class="btn btn-outline">📷 Scan QR / Barcode</button>
            <select id="prod-cat" class="filter-select">
              ${cats.map((c) => `<option value="${esc(c)}" ${c === state.productCategory ? "selected" : ""}>${esc(c)}</option>`).join("")}
            </select>
            <select id="prod-alert" class="filter-select">
              <option value="" ${state.productAlert === "" ? "selected" : ""}>All Status</option>
              <option value="low" ${state.productAlert === "low" ? "selected" : ""}>Low Stock</option>
              <option value="out" ${state.productAlert === "out" ? "selected" : ""}>Out of Stock</option>
              <option value="expiring" ${state.productAlert === "expiring" ? "selected" : ""}>Expiring Soon</option>
            </select>
          </div>
          ${isAdmin() ? `<button id="add-product-btn" class="btn btn-primary">+ Add Product</button>` : ""}
        </div>

        <div id="products-table-wrap" class="table-wrap"></div>
      </div>
    `;

    renderProductsTable(filtered);

    document.getElementById("prod-search").addEventListener("input", (e) => {
      state.productSearch = e.target.value;
      const next = state.products.filter((p) => {
        const q = state.productSearch.trim().toLowerCase();
        if (q && !p.name.toLowerCase().includes(q) && !p.barcode.toLowerCase().includes(q) && String(p.id) !== q) return false;
        if (state.productCategory !== "All" && p.category !== state.productCategory) return false;
        if (state.productAlert === "low" && p.stock_status !== "low_stock") return false;
        if (state.productAlert === "out" && p.stock_status !== "out_of_stock") return false;
        if (state.productAlert === "expiring" && !["expiring_soon", "expired"].includes(p.expiry_status)) return false;
        return true;
      });
      renderProductsTable(next);
    });
    document.getElementById("prod-cat").addEventListener("change", (e) => {
      state.productCategory = e.target.value;
      renderProducts();
    });
    document.getElementById("prod-alert").addEventListener("change", (e) => {
      state.productAlert = e.target.value;
      renderProducts();
    });
    if (isAdmin()) {
      document.getElementById("add-product-btn").addEventListener("click", () => openProductModal(null));
    }
    document.getElementById("prod-scan-btn").addEventListener("click", () => {
      openBarcodeScanner({
        title: "Scan QR Code or Barcode to Search",
        continuous: false,
        onScan: (code) => {
          const extracted = extractProductCode(code);
          state.productSearch = extracted;
          const el = document.getElementById("prod-search");
          if (el) {
            el.value = state.productSearch;
            el.dispatchEvent(new Event("input"));
          }
          return true;
        },
      });
    });
  }

  function renderProductsTable(list) {
    const wrap = document.getElementById("products-table-wrap");
    if (!wrap) return;
    if (list.length === 0) {
      wrap.innerHTML = `<p class="muted">No products found matching filters.</p>`;
      return;
    }
    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>ID / Barcode</th>
            <th>Product & Category</th>
            ${isAdmin() ? `<th class="text-right">Purchase</th>` : ""}
            <th class="text-right">Selling Rate</th>
            <th class="text-right">MRP</th>
            <th class="text-right">GST</th>
            <th>Stock</th>
            <th>Supplier & Expiry</th>
            <th class="text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${list
            .map(
              (p) => `
            <tr>
              <td class="small"><strong>#${p.id}</strong><div class="muted num">${esc(p.barcode)}</div></td>
              <td><strong>${esc(p.name)}</strong><div class="muted small">${esc(p.category)}</div></td>
              ${isAdmin() ? `<td class="text-right money">${formatINR(p.purchase_price)}</td>` : ""}
              <td class="text-right money"><strong>${formatINR(p.selling_rate)}</strong> / ${esc(p.unit)}</td>
              <td class="text-right money muted">${formatINR(p.mrp)}</td>
              <td class="text-right num">${p.gst_percent}%</td>
              <td>
                <div class="num">${formatQty(p.stock_qty, p.unit)}</div>
                ${stockBadge(p)}
              </td>
              <td class="small">
                <div>${esc(p.supplier)}</div>
                <div>${p.expiry_date ? `${esc(p.expiry_date)} ${expiryBadge(p)}` : `<span class="muted">No expiry</span>`}</div>
              </td>
              <td class="text-right">
                <div class="actions-cell">
                  <button class="btn btn-soft btn-xs qr-prod-btn" data-id="${p.id}" title="View / Print Product QR Code">QR</button>
                  ${
                    isAdmin()
                      ? `<button class="btn btn-outline btn-xs edit-prod-btn" data-id="${p.id}">Edit</button>
                         <button class="btn btn-danger btn-xs del-prod-btn" data-id="${p.id}">Delete</button>`
                      : ""
                  }
                </div>
              </td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll(".qr-prod-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prod = state.products.find((x) => x.id === Number(btn.dataset.id));
        if (prod) openProductQrModal(prod);
      });
    });

    wrap.querySelectorAll(".edit-prod-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prod = state.products.find((x) => x.id === Number(btn.dataset.id));
        if (prod) openProductModal(prod);
      });
    });
    wrap.querySelectorAll(".del-prod-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const prod = state.products.find((x) => x.id === Number(btn.dataset.id));
        if (!prod) return;
        if (!confirm(`Delete "${prod.name}"?`)) return;
        try {
          await api(`/api/products/${prod.id}`, { method: "DELETE" });
          toast(`Deleted ${prod.name}`, "success");
          await loadAndRenderView();
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  }

  function openProductModal(product) {
    const isEdit = Boolean(product);
    const p = product || {
      barcode: "",
      name: "",
      category: "Staples & Grains",
      unit: "kg",
      purchase_price: "",
      selling_rate: "",
      mrp: "",
      gst_percent: 5,
      supplier: "",
      expiry_date: "",
      stock_qty: 0,
      low_stock_threshold: 5,
    };

    const categories = [
      "Staples & Grains",
      "Dairy & Eggs",
      "Oils & Ghee",
      "Snacks & Beverages",
      "Spices & Masalas",
      "Vegetables & Fruits",
      "Personal & Home Care",
      "Bakery & Breakfast",
      "General",
    ];

    openModal(
      isEdit ? `Edit Product: ${p.name}` : "Add New Product",
      `
      <form id="product-form" class="form-stack">
        <div class="form-grid">
          <div class="field">
            <label for="pf-barcode">Barcode / Item Code *</label>
            <div class="input-with-btn">
              <input id="pf-barcode" type="text" required value="${esc(p.barcode)}" placeholder="e.g. 890100100121" />
              <button type="button" id="pf-scan-btn" class="btn btn-outline btn-sm">📷 Scan</button>
            </div>
          </div>
          <div class="field">
            <label for="pf-name">Product Name *</label>
            <input id="pf-name" type="text" required value="${esc(p.name)}" placeholder="e.g. Britannia Marie Gold" />
          </div>
          <div class="field">
            <label for="pf-category">Category *</label>
            <select id="pf-category">
              ${categories.map((c) => `<option value="${esc(c)}" ${c === p.category ? "selected" : ""}>${esc(c)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label for="pf-unit">Unit *</label>
            <select id="pf-unit">
              ${["kg", "g", "litre", "packet", "piece"].map((u) => `<option value="${u}" ${u === p.unit ? "selected" : ""}>${u}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label for="pf-purchase">Purchase Price (₹) *</label>
            <input id="pf-purchase" type="number" step="any" min="0" required value="${esc(p.purchase_price)}" />
          </div>
          <div class="field">
            <label for="pf-selling">Selling Rate per Unit (₹) *</label>
            <input id="pf-selling" type="number" step="any" min="0" required value="${esc(p.selling_rate)}" />
          </div>
          <div class="field">
            <label for="pf-mrp">MRP (₹) *</label>
            <input id="pf-mrp" type="number" step="any" min="0" required value="${esc(p.mrp)}" />
          </div>
          <div class="field">
            <label for="pf-gst">GST %</label>
            <input id="pf-gst" type="number" step="any" min="0" value="${esc(p.gst_percent)}" />
          </div>
          <div class="field">
            <label for="pf-supplier">Supplier *</label>
            <input id="pf-supplier" type="text" required value="${esc(p.supplier)}" placeholder="e.g. Shree Balaji Agro" />
          </div>
          <div class="field">
            <label for="pf-expiry">Expiry Date</label>
            <input id="pf-expiry" type="date" value="${esc(p.expiry_date || "")}" />
          </div>
          <div class="field">
            <label for="pf-stock">${isEdit ? "Current Stock" : "Opening Stock"}</label>
            <input id="pf-stock" type="number" step="any" min="0" value="${esc(p.stock_qty)}" />
          </div>
          <div class="field">
            <label for="pf-threshold">Low Stock Alert Level</label>
            <input id="pf-threshold" type="number" step="any" min="0" value="${esc(p.low_stock_threshold)}" />
          </div>
        </div>
        <div id="pf-error" class="alert alert-danger hidden"></div>
        <div style="display:flex;gap:10px;justify-content:flex-end">
          <button type="button" class="btn btn-outline" id="pf-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? "Save Changes" : "Add Product"}</button>
        </div>
      </form>
      `
    );

    document.getElementById("pf-cancel").addEventListener("click", closeModal);
    document.getElementById("pf-scan-btn").addEventListener("click", () => {
      openBarcodeScanner({
        title: "Scan QR Code or Barcode",
        continuous: false,
        onScan: (code) => {
          const inp = document.getElementById("pf-barcode");
          if (inp) inp.value = extractProductCode(code);
          return true;
        },
      });
    });
    document.getElementById("product-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("pf-error");
      errEl.classList.add("hidden");
      const payload = {
        barcode: document.getElementById("pf-barcode").value.trim(),
        name: document.getElementById("pf-name").value.trim(),
        category: document.getElementById("pf-category").value,
        unit: document.getElementById("pf-unit").value,
        purchase_price: Number(document.getElementById("pf-purchase").value),
        selling_rate: Number(document.getElementById("pf-selling").value),
        mrp: Number(document.getElementById("pf-mrp").value),
        gst_percent: Number(document.getElementById("pf-gst").value || 0),
        supplier: document.getElementById("pf-supplier").value.trim(),
        expiry_date: document.getElementById("pf-expiry").value || null,
        stock_qty: Number(document.getElementById("pf-stock").value || 0),
        low_stock_threshold: Number(document.getElementById("pf-threshold").value || 5),
      };
      try {
        if (isEdit) {
          await api(`/api/products/${product.id}`, { method: "PUT", body: JSON.stringify(payload) });
          toast("Product updated!", "success");
        } else {
          await api("/api/products", { method: "POST", body: JSON.stringify(payload) });
          toast("Product added!", "success");
        }
        closeModal();
        await loadAndRenderView();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    });
  }

  // ---------------- INVENTORY & STOCK ----------------
  function renderInventory() {
    const lowCount = state.products.filter((p) => p.stock_status === "low_stock").length;
    const outCount = state.products.filter((p) => p.stock_status === "out_of_stock").length;
    const expCount = state.products.filter((p) => ["expiring_soon", "expired"].includes(p.expiry_status)).length;

    document.getElementById("main-content").innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">Total Active Items</span>
          <span class="kpi-value num">${state.products.length}</span>
          <span class="kpi-sub">Tracked in store inventory</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Low Stock Alerts</span>
          <span class="kpi-value num" style="color:var(--amber)">${lowCount}</span>
          <span class="kpi-sub">At or below alert level</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Out of Stock</span>
          <span class="kpi-value num" style="color:var(--danger)">${outCount}</span>
          <span class="kpi-sub">Blocked from billing until restocked</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Expiring Soon / Expired</span>
          <span class="kpi-value num" style="color:var(--amber)">${expCount}</span>
          <span class="kpi-sub">Within 30 days</span>
        </div>
      </div>

      <div class="card">
        <div class="toolbar" style="margin-bottom:14px">
          <div class="pill-tabs">
            <button class="pill-tab ${state.inventoryTab === "stock" ? "active" : ""}" data-tab="stock">Current Stock</button>
            <button class="pill-tab ${state.inventoryTab === "alerts" ? "active" : ""}" data-tab="alerts">Alerts (${lowCount + outCount + expCount})</button>
            <button class="pill-tab ${state.inventoryTab === "history" ? "active" : ""}" data-tab="history">Stock Change History (${state.movements.length})</button>
          </div>
          ${isAdmin() ? `<button id="inv-add-stock-btn" class="btn btn-primary">+ Receive New Stock</button>` : ""}
        </div>

        <div id="inv-tab-body"></div>
      </div>
    `;

    document.querySelectorAll(".pill-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.inventoryTab = btn.dataset.tab;
        renderInventory();
      });
    });

    if (isAdmin()) {
      document.getElementById("inv-add-stock-btn").addEventListener("click", () => openAddStockModal(null));
    }

    if (state.inventoryTab === "history") {
      renderInventoryHistory();
    } else {
      renderInventoryStockTable(state.inventoryTab === "alerts");
    }
  }

  function renderInventoryStockTable(alertsOnly) {
    const body = document.getElementById("inv-tab-body");
    const q = state.inventorySearch.trim().toLowerCase();
    const list = state.products.filter((p) => {
      if (alertsOnly && p.stock_status === "in_stock" && p.expiry_status === "ok") return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.barcode.toLowerCase().includes(q) && !p.supplier.toLowerCase().includes(q)) return false;
      return true;
    });

    body.innerHTML = `
      <div style="margin-bottom:12px">
        <input id="inv-search" class="search-input" type="text" placeholder="Filter by product, barcode or supplier..." value="${esc(state.inventorySearch)}" />
      </div>
      ${
        list.length === 0
          ? `<p class="muted">${alertsOnly ? "No stock or expiry alerts right now!" : "No items match your filter."}</p>`
          : `<div class="table-wrap">
               <table>
                 <thead>
                   <tr>
                     <th>Product</th>
                     <th>Current Stock</th>
                     <th>Alert Level</th>
                     <th>Stock Status</th>
                     <th>Expiry</th>
                     <th>Supplier</th>
                     ${isAdmin() ? `<th class="text-right">Add Stock</th>` : ""}
                   </tr>
                 </thead>
                 <tbody>
                   ${list
                     .map(
                       (p) => `
                     <tr>
                       <td><strong>${esc(p.name)}</strong><div class="small muted num">${esc(p.barcode)}</div></td>
                       <td class="num"><strong>${formatQty(p.stock_qty, p.unit)}</strong></td>
                       <td class="num muted">${formatQty(p.low_stock_threshold, p.unit)}</td>
                       <td>${stockBadge(p)}</td>
                       <td class="small">${p.expiry_date ? `${esc(p.expiry_date)}<div>${expiryBadge(p)}</div>` : `<span class="muted">-</span>`}</td>
                       <td>${esc(p.supplier)}</td>
                       ${
                         isAdmin()
                           ? `<td class="text-right"><button class="btn btn-soft btn-xs inv-row-add" data-id="${p.id}">+ Add Stock</button></td>`
                           : ""
                       }
                     </tr>`
                     )
                     .join("")}
                 </tbody>
               </table>
             </div>`
      }
    `;

    const searchEl = document.getElementById("inv-search");
    searchEl.addEventListener("input", (e) => {
      state.inventorySearch = e.target.value;
      const pos = searchEl.selectionStart;
      renderInventoryStockTable(alertsOnly);
      const nextEl = document.getElementById("inv-search");
      nextEl.focus();
      nextEl.setSelectionRange(pos, pos);
    });

    body.querySelectorAll(".inv-row-add").forEach((btn) => {
      btn.addEventListener("click", () => openAddStockModal(Number(btn.dataset.id)));
    });
  }

  function renderInventoryHistory() {
    const body = document.getElementById("inv-tab-body");
    if (state.movements.length === 0) {
      body.innerHTML = `<p class="muted">No stock movements logged yet.</p>`;
      return;
    }
    body.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Product</th>
              <th>Type</th>
              <th class="text-right">Change</th>
              <th class="text-right">Before → After</th>
              <th>Supplier / Ref</th>
              <th>By</th>
            </tr>
          </thead>
          <tbody>
            ${state.movements
              .map((m) => {
                const isPos = m.qty_change >= 0;
                const badgeClass =
                  m.change_type === "stock_in"
                    ? "badge-green"
                    : m.change_type === "sale"
                    ? "badge-blue"
                    : m.change_type === "opening"
                    ? "badge-gray"
                    : "badge-amber";
                const label =
                  m.change_type === "stock_in"
                    ? "Stock In"
                    : m.change_type === "sale"
                    ? "Sale"
                    : m.change_type === "opening"
                    ? "Opening"
                    : "Adjustment";
                return `
                  <tr>
                    <td class="small"><div>${esc(m.movement_date)}</div><div class="muted">${formatDateTime(m.created_at)}</div></td>
                    <td><strong>${esc(m.product_name)}</strong></td>
                    <td><span class="badge ${badgeClass}">${label}</span></td>
                    <td class="text-right num" style="font-weight:700;color:${isPos ? "var(--primary)" : "var(--danger)"}">
                      ${isPos ? "+" : ""}${formatQty(m.qty_change, m.unit)}
                    </td>
                    <td class="text-right num small">${formatQty(m.stock_before, "")} → <strong>${formatQty(m.stock_after, m.unit)}</strong></td>
                    <td class="small">
                      ${m.supplier ? `<div>${esc(m.supplier)}</div>` : ""}
                      <div class="muted">${esc(m.reference_no || "")}${m.note ? ` · ${esc(m.note)}` : ""}</div>
                    </td>
                    <td class="small">${esc(m.user_name)}</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  function openAddStockModal(preselectedProductId) {
    const selected = state.products.find((p) => p.id === preselectedProductId) || state.products[0];
    if (!selected) {
      toast("Add a product first before adding stock.", "error");
      return;
    }

    openModal(
      "Receive New Stock",
      `
      <form id="stock-in-form" class="form-stack">
        <div class="field">
          <label for="si-product">Select Product *</label>
          <select id="si-product">
            ${state.products
              .map(
                (p) =>
                  `<option value="${p.id}" ${p.id === selected.id ? "selected" : ""}>${esc(p.name)} (Current: ${formatQty(p.stock_qty, p.unit)})</option>`
              )
              .join("")}
          </select>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="si-qty">Quantity Arrived (<span id="si-unit-lbl">${esc(selected.unit)}</span>) *</label>
            <input id="si-qty" type="number" step="any" min="0.01" required placeholder="e.g. 25 or 12.5" />
          </div>
          <div class="field">
            <label for="si-date">Arrival Date *</label>
            <input id="si-date" type="date" required value="${todayISO()}" />
          </div>
          <div class="field">
            <label for="si-supplier">Supplier *</label>
            <input id="si-supplier" type="text" required value="${esc(selected.supplier)}" />
          </div>
          <div class="field">
            <label for="si-pp">Purchase Price / Unit (₹, optional)</label>
            <input id="si-pp" type="number" step="any" min="0" value="${esc(selected.purchase_price)}" />
          </div>
        </div>
        <div class="field">
          <label for="si-note">Note / Invoice No. (Optional)</label>
          <input id="si-note" type="text" placeholder="e.g. Morning delivery batch #42" />
        </div>
        <div id="si-error" class="alert alert-danger hidden"></div>
        <div style="display:flex;gap:10px;justify-content:flex-end">
          <button type="button" class="btn btn-outline" id="si-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Add to Stock</button>
        </div>
      </form>
      `
    );

    const prodSel = document.getElementById("si-product");
    prodSel.addEventListener("change", () => {
      const prod = state.products.find((p) => p.id === Number(prodSel.value));
      if (prod) {
        document.getElementById("si-unit-lbl").textContent = prod.unit;
        document.getElementById("si-supplier").value = prod.supplier;
        document.getElementById("si-pp").value = prod.purchase_price;
      }
    });

    document.getElementById("si-cancel").addEventListener("click", closeModal);
    document.getElementById("stock-in-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("si-error");
      errEl.classList.add("hidden");
      try {
        await api("/api/inventory/add-stock", {
          method: "POST",
          body: JSON.stringify({
            product_id: Number(prodSel.value),
            qty: Number(document.getElementById("si-qty").value),
            movement_date: document.getElementById("si-date").value,
            supplier: document.getElementById("si-supplier").value.trim(),
            purchase_price: document.getElementById("si-pp").value,
            note: document.getElementById("si-note").value.trim(),
          }),
        });
        toast("Stock updated successfully!", "success");
        closeModal();
        await loadAndRenderView();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    });
  }

  // ---------------- NEW STOCK & ITEMS (OWNER + CASHIER) ----------------
  function renderStockIntake() {
    const firstProd = state.products[0];
    const categories = [
      "Staples & Grains",
      "Dairy & Eggs",
      "Oils & Ghee",
      "Snacks & Beverages",
      "Spices & Masalas",
      "Vegetables & Fruits",
      "Personal & Home Care",
      "Bakery & Breakfast",
      "General",
    ];
    const intakeMovements = state.movements.filter(
      (m) => m.change_type === "stock_in" || m.change_type === "opening"
    );

    document.getElementById("main-content").innerHTML = `
      <div class="alert alert-info">
        Both <strong>Owner (Admin)</strong> and <strong>Cashier</strong> can receive new stock arrivals and register new grocery items here.
      </div>

      <div class="split-2">
        <div class="card">
          <div class="card-header">
            <h3>1. Receive New Stock (Existing Item)</h3>
            <button type="button" id="ns-scan-prod-btn" class="btn btn-soft btn-xs">📷 Scan QR / Barcode</button>
          </div>
          ${
            state.products.length === 0
              ? `<p class="muted">No products yet. Add a new item on the right first.</p>`
              : `<form id="ns-stock-form" class="form-stack">
                   <div class="field">
                     <label for="ns-product">Select Product *</label>
                     <select id="ns-product">
                       ${state.products
                         .map(
                           (p) =>
                             `<option value="${p.id}">${esc(p.name)} — ${formatQty(p.stock_qty, p.unit)} in stock (#${esc(p.barcode)})</option>`
                         )
                         .join("")}
                     </select>
                   </div>
                   <div class="form-grid">
                     <div class="field">
                       <label for="ns-qty">Quantity Received (<span id="ns-unit-lbl">${esc(firstProd.unit)}</span>) *</label>
                       <input id="ns-qty" type="number" step="any" min="0.01" required placeholder="e.g. 20 or 5.5" />
                     </div>
                     <div class="field">
                       <label for="ns-date">Received Date *</label>
                       <input id="ns-date" type="date" required value="${todayISO()}" />
                     </div>
                     <div class="field ${isAdmin() ? "" : "full-span"}">
                       <label for="ns-supplier">Supplier *</label>
                       <input id="ns-supplier" type="text" required value="${esc(firstProd.supplier)}" />
                     </div>
                     ${
                       isAdmin()
                         ? `<div class="field">
                              <label for="ns-pp">Purchase Price / Unit (₹, optional)</label>
                              <input id="ns-pp" type="number" step="any" min="0" value="${esc(firstProd.purchase_price)}" />
                            </div>`
                         : ""
                     }
                   </div>
                   <div class="field">
                     <label for="ns-note">Invoice / Delivery Note (Optional)</label>
                     <input id="ns-note" type="text" placeholder="e.g. Received from supplier / Invoice #102" />
                   </div>
                   <div id="ns-stock-error" class="alert alert-danger hidden"></div>
                   <button type="submit" class="btn btn-primary btn-block">+ Add Received Stock</button>
                 </form>`
          }
        </div>

        <div class="card">
          <div class="card-header">
            <h3>2. Add New Item (Brand New Product)</h3>
          </div>
          <form id="ns-new-item-form" class="form-stack">
            <div class="form-grid">
              <div class="field">
                <label for="ni-barcode">Barcode / Item Code *</label>
                <div class="input-with-btn">
                  <input id="ni-barcode" type="text" required placeholder="e.g. 890100100125" />
                  <button type="button" id="ni-scan-btn" class="btn btn-outline btn-sm">📷 Scan</button>
                </div>
              </div>
              <div class="field">
                <label for="ni-name">Item Name *</label>
                <input id="ni-name" type="text" required placeholder="e.g. Britannia Good Day" />
              </div>
              <div class="field">
                <label for="ni-category">Category *</label>
                <select id="ni-category">
                  ${categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}
                </select>
              </div>
              <div class="field">
                <label for="ni-unit">Unit *</label>
                <select id="ni-unit">
                  ${["kg", "g", "litre", "packet", "piece"].map((u) => `<option value="${u}">${u}</option>`).join("")}
                </select>
              </div>
              ${
                isAdmin()
                  ? `<div class="field">
                       <label for="ni-purchase">Purchase Price (₹) *</label>
                       <input id="ni-purchase" type="number" step="any" min="0" required placeholder="0.00" />
                     </div>`
                  : ""
              }
              <div class="field">
                <label for="ni-selling">Selling Rate per Unit (₹) *</label>
                <input id="ni-selling" type="number" step="any" min="0" required placeholder="0.00" />
              </div>
              <div class="field">
                <label for="ni-mrp">MRP (₹) *</label>
                <input id="ni-mrp" type="number" step="any" min="0" required placeholder="0.00" />
              </div>
              <div class="field">
                <label for="ni-gst">GST %</label>
                <input id="ni-gst" type="number" step="any" min="0" value="5" />
              </div>
              <div class="field">
                <label for="ni-supplier">Supplier *</label>
                <input id="ni-supplier" type="text" required placeholder="e.g. Shree Balaji Agro" />
              </div>
              <div class="field">
                <label for="ni-expiry">Expiry Date</label>
                <input id="ni-expiry" type="date" />
              </div>
              <div class="field">
                <label for="ni-stock">Opening Stock Received *</label>
                <input id="ni-stock" type="number" step="any" min="0" required value="0" />
              </div>
              <div class="field">
                <label for="ni-threshold">Low Stock Alert Level</label>
                <input id="ni-threshold" type="number" step="any" min="0" value="5" />
              </div>
            </div>
            <div id="ni-error" class="alert alert-danger hidden"></div>
            <button type="submit" class="btn btn-primary btn-block">+ Save New Item to Store</button>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Recent Received Stock & New Items</h3>
          <span class="badge badge-green">${intakeMovements.length} entries</span>
        </div>
        ${
          intakeMovements.length === 0
            ? `<p class="muted">No stock receipts logged yet.</p>`
            : `<div class="table-wrap">
                 <table>
                   <thead>
                     <tr>
                       <th>Date</th>
                       <th>Item</th>
                       <th>Type</th>
                       <th class="text-right">Added</th>
                       <th class="text-right">Before → After</th>
                       <th>Supplier</th>
                       <th>Received By</th>
                     </tr>
                   </thead>
                   <tbody>
                     ${intakeMovements
                       .slice(0, 20)
                       .map(
                         (m) => `
                       <tr>
                         <td class="small"><div>${esc(m.movement_date)}</div><div class="muted">${formatDateTime(m.created_at)}</div></td>
                         <td><strong>${esc(m.product_name)}</strong></td>
                         <td><span class="badge ${m.change_type === "stock_in" ? "badge-green" : "badge-blue"}">${m.change_type === "stock_in" ? "Stock Received" : "New Item"}</span></td>
                         <td class="text-right num" style="font-weight:700;color:var(--primary)">+${formatQty(m.qty_change, m.unit)}</td>
                         <td class="text-right num small">${formatQty(m.stock_before, "")} → <strong>${formatQty(m.stock_after, m.unit)}</strong></td>
                         <td class="small">${esc(m.supplier || "-")}</td>
                         <td class="small">${esc(m.user_name)}</td>
                       </tr>`
                       )
                       .join("")}
                   </tbody>
                 </table>
               </div>`
        }
      </div>
    `;

    if (state.products.length > 0) {
      const prodSel = document.getElementById("ns-product");
      const updateSelectedProdMeta = () => {
        const prod = state.products.find((p) => p.id === Number(prodSel.value));
        if (!prod) return;
        document.getElementById("ns-unit-lbl").textContent = prod.unit;
        document.getElementById("ns-supplier").value = prod.supplier;
        const ppEl = document.getElementById("ns-pp");
        if (ppEl) ppEl.value = prod.purchase_price;
      };
      prodSel.addEventListener("change", updateSelectedProdMeta);

      document.getElementById("ns-scan-prod-btn").addEventListener("click", () => {
        openBarcodeScanner({
          title: "Scan Item to Receive Stock",
          continuous: false,
          onScan: (code) => {
            const match = findProductFromScan(code);
            if (match) {
              prodSel.value = String(match.id);
              updateSelectedProdMeta();
              document.getElementById("ns-qty").focus();
              return { ok: true, message: `Selected: ${match.name}` };
            }
            return false;
          },
        });
      });

      document.getElementById("ns-stock-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const errEl = document.getElementById("ns-stock-error");
        errEl.classList.add("hidden");
        const payload = {
          product_id: Number(prodSel.value),
          qty: Number(document.getElementById("ns-qty").value),
          movement_date: document.getElementById("ns-date").value,
          supplier: document.getElementById("ns-supplier").value.trim(),
          note: document.getElementById("ns-note").value.trim(),
        };
        const ppEl = document.getElementById("ns-pp");
        if (ppEl) payload.purchase_price = ppEl.value;
        try {
          const res = await api("/api/inventory/add-stock", {
            method: "POST",
            body: JSON.stringify(payload),
          });
          toast(`Received stock for ${res.product.name} (Now: ${formatQty(res.product.stock_qty, res.product.unit)})`, "success");
          await loadAndRenderView();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.classList.remove("hidden");
        }
      });
    }

    document.getElementById("ni-scan-btn").addEventListener("click", () => {
      openBarcodeScanner({
        title: "Scan New Item Barcode / QR",
        continuous: false,
        onScan: (code) => {
          document.getElementById("ni-barcode").value = extractProductCode(code);
          return true;
        },
      });
    });

    document.getElementById("ns-new-item-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("ni-error");
      errEl.classList.add("hidden");
      const payload = {
        barcode: document.getElementById("ni-barcode").value.trim(),
        name: document.getElementById("ni-name").value.trim(),
        category: document.getElementById("ni-category").value,
        unit: document.getElementById("ni-unit").value,
        selling_rate: Number(document.getElementById("ni-selling").value),
        mrp: Number(document.getElementById("ni-mrp").value),
        gst_percent: Number(document.getElementById("ni-gst").value || 0),
        supplier: document.getElementById("ni-supplier").value.trim(),
        expiry_date: document.getElementById("ni-expiry").value || null,
        stock_qty: Number(document.getElementById("ni-stock").value || 0),
        low_stock_threshold: Number(document.getElementById("ni-threshold").value || 5),
      };
      const ppEl = document.getElementById("ni-purchase");
      if (ppEl) payload.purchase_price = Number(ppEl.value);
      try {
        const res = await api("/api/products", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        toast(`Added new item "${res.product.name}" to store!`, "success");
        await loadAndRenderView();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    });
  }

  // ---------------- REPORTS ----------------
  function renderReports() {
    const r = state.reports;
    const dSum = r.daily_summary;
    const mSum = r.monthly_summary;

    const filteredBills = state.bills.filter((b) => {
      const q = state.billSearch.trim().toLowerCase();
      if (q && !b.bill_no.toLowerCase().includes(q) && !(b.customer_name || "").toLowerCase().includes(q) && !b.cashier_name.toLowerCase().includes(q)) {
        return false;
      }
      if (state.billPaymentFilter !== "All" && b.payment_method !== state.billPaymentFilter) return false;
      return true;
    });

    document.getElementById("main-content").innerHTML = `
      <div class="card">
        <div class="toolbar">
          <div class="toolbar-filters">
            <div>
              <label for="rep-date">Daily Report Date</label>
              <input id="rep-date" type="date" value="${esc(state.reportDate)}" />
            </div>
            <div>
              <label for="rep-month">Monthly Report Month</label>
              <input id="rep-month" type="month" value="${esc(state.reportMonth)}" />
            </div>
          </div>
        </div>
      </div>

      <div class="split-2">
        <div class="card">
          <div class="card-header">
            <h3>Daily Sales (${esc(r.date)})</h3>
            <span class="badge badge-blue">${dSum.bills_count} bills</span>
          </div>
          <div class="summary-lines" style="border-top:none;margin:0;padding-top:0">
            <div class="summary-row"><span>Total Sales</span><strong class="money">${formatINR(dSum.sales_total)}</strong></div>
            <div class="summary-row"><span>Net Profit</span><strong class="money" style="color:var(--primary)">${formatINR(dSum.profit_total)}</strong></div>
            <div class="summary-row"><span>GST Collected</span><span class="money">${formatINR(dSum.gst_total)}</span></div>
            <div class="summary-row"><span>Discounts Given</span><span class="money">${formatINR(dSum.discount_total)}</span></div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3>Monthly Sales (${esc(r.month)})</h3>
            <span class="badge badge-green">${mSum.bills_count} bills</span>
          </div>
          <div class="summary-lines" style="border-top:none;margin:0;padding-top:0">
            <div class="summary-row"><span>Total Monthly Sales</span><strong class="money">${formatINR(mSum.sales_total)}</strong></div>
            <div class="summary-row"><span>Monthly Profit</span><strong class="money" style="color:var(--primary)">${formatINR(mSum.profit_total)}</strong></div>
            <div class="summary-row"><span>GST Collected</span><span class="money">${formatINR(mSum.gst_total)}</span></div>
            <div class="summary-row"><span>Discounts Given</span><span class="money">${formatINR(mSum.discount_total)}</span></div>
          </div>
        </div>
      </div>

      <div class="split-2">
        <div class="card">
          <div class="card-header"><h3>Best-Selling Products (${esc(r.month)})</h3></div>
          ${
            r.best_selling.length === 0
              ? `<p class="muted">No product sales in this month.</p>`
              : `<div class="table-wrap">
                   <table>
                     <thead><tr><th>Product</th><th class="text-right">Qty Sold</th><th class="text-right">Revenue</th><th class="text-right">Profit</th></tr></thead>
                     <tbody>
                       ${r.best_selling
                         .map(
                           (item) => `
                         <tr>
                           <td><strong>${esc(item.product_name)}</strong></td>
                           <td class="text-right num">${formatQty(item.total_qty, item.unit)}</td>
                           <td class="text-right money">${formatINR(item.total_revenue)}</td>
                           <td class="text-right money" style="color:var(--primary)">${formatINR(item.total_profit)}</td>
                         </tr>`
                         )
                         .join("")}
                     </tbody>
                   </table>
                 </div>`
          }
        </div>

        <div class="card">
          <div class="card-header"><h3>Day-by-Day & Payment Breakdown</h3></div>
          ${
            r.payment_breakdown.length > 0
              ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px">
                   ${r.payment_breakdown
                     .map(
                       (pm) => `<span class="chip">${esc(pm.payment_method)}: <strong class="money" style="margin-left:4px">${formatINR(pm.sales_total)}</strong> (${pm.bills_count})</span>`
                     )
                     .join("")}
                 </div>`
              : ""
          }
          ${
            r.daily_breakdown.length === 0
              ? `<p class="muted">No daily sales data for this month.</p>`
              : `<div class="table-wrap">
                   <table>
                     <thead><tr><th>Date</th><th class="text-right">Bills</th><th class="text-right">Sales</th><th class="text-right">Profit</th></tr></thead>
                     <tbody>
                       ${r.daily_breakdown
                         .map(
                           (day) => `
                         <tr>
                           <td class="num">${esc(day.bill_date)}</td>
                           <td class="text-right num">${day.bills_count}</td>
                           <td class="text-right money">${formatINR(day.sales_total)}</td>
                           <td class="text-right money" style="color:var(--primary)">${formatINR(day.profit_total)}</td>
                         </tr>`
                         )
                         .join("")}
                     </tbody>
                   </table>
                 </div>`
          }
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Bill History (${esc(r.month)})</h3>
          <div class="toolbar-filters" style="flex:0 1 auto">
            <input id="rep-bill-search" class="search-input" type="text" placeholder="Search bill no, customer, cashier..." value="${esc(state.billSearch)}" />
            <select id="rep-pay-filter" class="filter-select">
              ${["All", "Cash", "UPI", "Card", "Credit"].map((m) => `<option value="${m}" ${m === state.billPaymentFilter ? "selected" : ""}>${m}</option>`).join("")}
            </select>
          </div>
        </div>
        <div id="rep-bills-table"></div>
      </div>
    `;

    renderReportBillsTable(filteredBills);

    document.getElementById("rep-date").addEventListener("change", (e) => {
      state.reportDate = e.target.value || todayISO();
      loadAndRenderView();
    });
    document.getElementById("rep-month").addEventListener("change", (e) => {
      state.reportMonth = e.target.value || todayISO().slice(0, 7);
      loadAndRenderView();
    });
    document.getElementById("rep-bill-search").addEventListener("input", (e) => {
      state.billSearch = e.target.value;
      const next = state.bills.filter((b) => {
        const q = state.billSearch.trim().toLowerCase();
        if (q && !b.bill_no.toLowerCase().includes(q) && !(b.customer_name || "").toLowerCase().includes(q) && !b.cashier_name.toLowerCase().includes(q)) return false;
        if (state.billPaymentFilter !== "All" && b.payment_method !== state.billPaymentFilter) return false;
        return true;
      });
      renderReportBillsTable(next);
    });
    document.getElementById("rep-pay-filter").addEventListener("change", (e) => {
      state.billPaymentFilter = e.target.value;
      renderReports();
    });
  }

  function renderReportBillsTable(bills) {
    const wrap = document.getElementById("rep-bills-table");
    if (!wrap) return;
    if (bills.length === 0) {
      wrap.innerHTML = `<p class="muted">No bills found for the selected filters.</p>`;
      return;
    }
    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Bill No</th>
              <th>Date & Time</th>
              <th>Cashier</th>
              <th>Payment</th>
              <th class="text-right">GST</th>
              <th class="text-right">Grand Total</th>
              <th class="text-right">Profit</th>
              <th class="text-right">Receipt</th>
            </tr>
          </thead>
          <tbody>
            ${bills
              .map(
                (b) => `
              <tr>
                <td><strong>${esc(b.bill_no)}</strong></td>
                <td class="small">${formatDateTime(b.created_at)}</td>
                <td>${esc(b.cashier_name)}</td>
                <td>
                  <span class="badge badge-blue">${esc(b.payment_method)}</span>
                  ${b.customer_name ? `<div class="small muted">${esc(b.customer_name)}</div>` : ""}
                </td>
                <td class="text-right money small">${formatINR(b.gst_total)}</td>
                <td class="text-right money"><strong>${formatINR(b.grand_total)}</strong></td>
                <td class="text-right money" style="color:var(--primary)">${formatINR(b.profit_total)}</td>
                <td class="text-right"><button class="btn btn-outline btn-xs rep-view-bill" data-id="${b.id}">View / Print</button></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;
    wrap.querySelectorAll(".rep-view-bill").forEach((btn) => {
      btn.addEventListener("click", () => openReceiptModal(Number(btn.dataset.id)));
    });
  }

  // ---------------- RECEIPT & MODALS ----------------
  async function openReceiptModal(billId) {
    try {
      const res = await api(`/api/bills/${billId}`);
      showReceiptModal(res.bill);
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function buildReceiptHtml(bill) {
    const store = bill.store || state.store || { name: "Chotelal Kirana Store", address: "Chilbila, Pratapgarh, Uttar Pradesh - 230403", phone: "", gstin: "" };
    return `
      <div class="receipt-paper">
        <div class="receipt-center">
          <strong style="font-size:15px">${esc(store.name)}</strong>
          <div>${esc(store.address)}</div>
          <div>Ph: ${esc(store.phone)} | GSTIN: ${esc(store.gstin)}</div>
        </div>
        <hr class="receipt-divider" />
        <div class="receipt-kv"><span>Bill No:</span><strong>${esc(bill.bill_no)}</strong></div>
        <div class="receipt-kv"><span>Date:</span><span>${formatDateTime(bill.created_at)}</span></div>
        <div class="receipt-kv"><span>Cashier:</span><span>${esc(bill.cashier_name)}</span></div>
        <div class="receipt-kv"><span>Payment:</span><strong>${esc(bill.payment_method === "Credit" ? "Credit (Udhaar)" : bill.payment_method)}</strong></div>
        ${bill.customer_name ? `<div class="receipt-kv"><span>Customer:</span><span>${esc(bill.customer_name)} ${bill.customer_phone ? `(${esc(bill.customer_phone)})` : ""}</span></div>` : ""}
        ${bill.payment_ref ? `<div class="receipt-kv"><span>Ref:</span><span>${esc(bill.payment_ref)}</span></div>` : ""}
        <hr class="receipt-divider" />
        <table class="receipt-table">
          <thead>
            <tr>
              <th>Item</th>
              <th class="text-right">Qty</th>
              <th class="text-right">Rate</th>
              <th class="text-right">Amt</th>
            </tr>
          </thead>
          <tbody>
            ${bill.items
              .map(
                (it) => `
              <tr>
                <td>${esc(it.product_name)}${it.gst_percent > 0 ? `<div style="font-size:11px;color:#555">GST ${it.gst_percent}%: ${formatINR(it.line_gst)}</div>` : ""}</td>
                <td class="text-right">${formatQty(it.qty, it.unit)}</td>
                <td class="text-right">${formatINR(it.selling_rate)}</td>
                <td class="text-right">${formatINR(it.line_total)}</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
        <hr class="receipt-divider" />
        <div class="receipt-kv"><span>Items Subtotal:</span><span>${formatINR(bill.subtotal)}</span></div>
        <div class="receipt-kv"><span>Total GST:</span><span>${formatINR(bill.gst_total)}</span></div>
        ${bill.discount_amount > 0 ? `<div class="receipt-kv"><span>Discount:</span><span>-${formatINR(bill.discount_amount)}</span></div>` : ""}
        <div class="receipt-kv" style="font-size:15px;font-weight:700;margin-top:6px">
          <span>GRAND TOTAL:</span><span>${formatINR(bill.grand_total)}</span>
        </div>
        ${
          bill.payment_method === "Cash" && bill.cash_received !== null
            ? `<div class="receipt-kv"><span>Cash Received:</span><span>${formatINR(bill.cash_received)}</span></div>
               <div class="receipt-kv"><span>Change Returned:</span><span>${formatINR(bill.change_amount)}</span></div>`
            : ""
        }
        <hr class="receipt-divider" />
        <div class="receipt-center">
          <div>Thank you for shopping with us!</div>
          <div style="font-size:11px">Please verify items before leaving the counter.</div>
        </div>
      </div>
    `;
  }

  function showReceiptModal(bill) {
    const html = buildReceiptHtml(bill);
    document.getElementById("print-receipt-area").innerHTML = html;
    openModal(
      `Receipt — ${bill.bill_no}`,
      `
      ${html}
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px">
        <button type="button" class="btn btn-outline" id="rec-close-btn">Close</button>
        <button type="button" class="btn btn-primary" id="rec-print-btn">Print Receipt</button>
      </div>
      `
    );
    document.getElementById("rec-close-btn").addEventListener("click", closeModal);
    document.getElementById("rec-print-btn").addEventListener("click", () => {
      window.print();
    });
  }

  function openModal(title, bodyHtml) {
    document.getElementById("modal-title").textContent = title;
    document.getElementById("modal-body").innerHTML = bodyHtml;
    document.getElementById("modal-overlay").classList.remove("hidden");
  }

  function closeModal() {
    document.getElementById("modal-overlay").classList.add("hidden");
    document.getElementById("modal-body").innerHTML = "";
  }

  // ---------------- ACCOUNTS & PASSWORD ----------------
  function renderAccounts() {
    const store = state.store || { name: "Chotelal Kirana Store", address: "", phone: "", gstin: "", upi_id: "chotelalkirana@upi" };
    const adminSection = isAdmin()
      ? `
      <div class="card">
        <div class="card-header">
          <h3>Store & Online UPI Payment Settings</h3>
          <span class="badge badge-green">Admin Only</span>
        </div>
        <form id="store-settings-form" class="form-stack">
          <div class="form-grid">
            <div class="field">
              <label for="st-upi">Store UPI ID (for Customer Payment QR) *</label>
              <input id="st-upi" type="text" required value="${esc(store.upi_id || "")}" placeholder="e.g. chotelal@okicici or 9845012345@ybl" />
            </div>
            <div class="field">
              <label for="st-name">Store Name *</label>
              <input id="st-name" type="text" required value="${esc(store.name || "")}" />
            </div>
            <div class="field">
              <label for="st-phone">Store Phone</label>
              <input id="st-phone" type="text" value="${esc(store.phone || "")}" />
            </div>
            <div class="field">
              <label for="st-gstin">GSTIN</label>
              <input id="st-gstin" type="text" value="${esc(store.gstin || "")}" />
            </div>
            <div class="field full-span">
              <label for="st-address">Store Address</label>
              <input id="st-address" type="text" value="${esc(store.address || "")}" />
            </div>
          </div>
          <div id="st-error" class="alert alert-danger hidden"></div>
          <div style="display:flex;justify-content:flex-end">
            <button type="submit" class="btn btn-primary">Save Store & UPI Settings</button>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Create New Store Account</h3>
          <span class="badge badge-green">Admin Only</span>
        </div>
        <form id="create-user-form" class="form-stack">
          <div class="form-grid">
            <div class="field">
              <label for="cu-fullname">Full Name *</label>
              <input id="cu-fullname" type="text" required placeholder="e.g. Ramesh Yadav" />
            </div>
            <div class="field">
              <label for="cu-username">Username *</label>
              <input id="cu-username" type="text" required minlength="3" maxlength="32" placeholder="e.g. ramesh" />
            </div>
            <div class="field">
              <label for="cu-role">Role *</label>
              <select id="cu-role">
                <option value="cashier">Cashier (Billing + View Stock/Rates)</option>
                <option value="admin">Admin (Full Access)</option>
              </select>
            </div>
            <div class="field">
              <label for="cu-password">Password *</label>
              <input id="cu-password" type="password" required minlength="8" placeholder="Minimum 8 characters" />
            </div>
          </div>
          <div id="cu-error" class="alert alert-danger hidden"></div>
          <div style="display:flex;justify-content:flex-end">
            <button type="submit" class="btn btn-primary">+ Create Account</button>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Store Accounts (${state.users.length})</h3>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Username</th>
                <th>Full Name</th>
                <th>Role</th>
                <th>Created</th>
                <th class="text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              ${state.users
                .map(
                  (u) => `
                <tr>
                  <td><strong>${esc(u.username)}</strong></td>
                  <td>${esc(u.full_name)}</td>
                  <td><span class="badge ${u.role === "admin" ? "badge-green" : "badge-blue"}">${esc(u.role)}</span></td>
                  <td class="small muted">${formatDateTime(u.created_at)}</td>
                  <td class="text-right">
                    <button type="button" class="btn btn-outline btn-xs reset-pw-btn" data-id="${u.id}" data-username="${esc(u.username)}">Reset Password</button>
                  </td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>`
      : "";

    document.getElementById("main-content").innerHTML = `
      <div class="split-2">
        <div class="card">
          <div class="card-header">
            <h3>My Profile</h3>
            <span class="badge ${isAdmin() ? "badge-green" : "badge-blue"}">${esc(state.user.role)}</span>
          </div>
          <div class="summary-lines" style="border-top:none;margin:0;padding-top:0">
            <div class="summary-row"><span>Full Name</span><strong>${esc(state.user.full_name)}</strong></div>
            <div class="summary-row"><span>Username</span><strong class="num">${esc(state.user.username)}</strong></div>
            <div class="summary-row"><span>Role</span><span>${isAdmin() ? "Admin (Full Access)" : "Cashier (Billing & View)"}</span></div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3>Change My Password</h3>
          </div>
          <form id="change-pw-form" class="form-stack">
            <div class="field">
              <label for="cp-current">Current Password *</label>
              <input id="cp-current" type="password" required autocomplete="current-password" />
            </div>
            <div class="field">
              <label for="cp-new">New Password *</label>
              <input id="cp-new" type="password" required minlength="8" placeholder="Minimum 8 characters" autocomplete="new-password" />
            </div>
            <div class="field">
              <label for="cp-confirm">Confirm New Password *</label>
              <input id="cp-confirm" type="password" required minlength="8" autocomplete="new-password" />
            </div>
            <div id="cp-error" class="alert alert-danger hidden"></div>
            <button type="submit" class="btn btn-primary">Update Password</button>
          </form>
        </div>
      </div>
      ${adminSection}
    `;

    document.getElementById("change-pw-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("cp-error");
      errEl.classList.add("hidden");
      const current_password = document.getElementById("cp-current").value;
      const new_password = document.getElementById("cp-new").value;
      const confirm = document.getElementById("cp-confirm").value;
      if (new_password !== confirm) {
        errEl.textContent = "New passwords do not match.";
        errEl.classList.remove("hidden");
        return;
      }
      try {
        await api("/api/change-password", {
          method: "POST",
          body: JSON.stringify({ current_password, new_password }),
        });
        toast("Password updated! Please sign in with your new password.", "success");
        await handleLogout(false);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    });

    if (isAdmin()) {
      document.getElementById("store-settings-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const errEl = document.getElementById("st-error");
        errEl.classList.add("hidden");
        try {
          const res = await api("/api/store-settings", {
            method: "PUT",
            body: JSON.stringify({
              upi_id: document.getElementById("st-upi").value.trim(),
              name: document.getElementById("st-name").value.trim(),
              phone: document.getElementById("st-phone").value.trim(),
              gstin: document.getElementById("st-gstin").value.trim(),
              address: document.getElementById("st-address").value.trim(),
            }),
          });
          state.store = res.store;
          document.getElementById("sidebar-store-name").textContent = res.store.name;
          toast("Store & UPI payment settings saved!", "success");
        } catch (err) {
          errEl.textContent = err.message;
          errEl.classList.remove("hidden");
        }
      });

      document.getElementById("create-user-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const errEl = document.getElementById("cu-error");
        errEl.classList.add("hidden");
        try {
          await api("/api/users", {
            method: "POST",
            body: JSON.stringify({
              full_name: document.getElementById("cu-fullname").value.trim(),
              username: document.getElementById("cu-username").value.trim(),
              role: document.getElementById("cu-role").value,
              password: document.getElementById("cu-password").value,
            }),
          });
          toast("New account created!", "success");
          await loadAndRenderView();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.classList.remove("hidden");
        }
      });

      document.querySelectorAll(".reset-pw-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = Number(btn.dataset.id);
          const uname = btn.dataset.username;
          openModal(
            `Reset Password — ${uname}`,
            `
            <form id="reset-pw-form" class="form-stack">
              <div class="field">
                <label for="rp-new">New Password (min 8 characters) *</label>
                <input id="rp-new" type="password" required minlength="8" autocomplete="new-password" />
              </div>
              <div id="rp-error" class="alert alert-danger hidden"></div>
              <div style="display:flex;gap:10px;justify-content:flex-end">
                <button type="button" class="btn btn-outline" id="rp-cancel">Cancel</button>
                <button type="submit" class="btn btn-primary">Reset Password</button>
              </div>
            </form>
            `
          );
          document.getElementById("rp-cancel").addEventListener("click", closeModal);
          document.getElementById("reset-pw-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const errBox = document.getElementById("rp-error");
            errBox.classList.add("hidden");
            try {
              await api(`/api/users/${uid}/reset-password`, {
                method: "POST",
                body: JSON.stringify({ new_password: document.getElementById("rp-new").value }),
              });
              toast(`Password reset for ${uname}.`, "success");
              closeModal();
            } catch (err) {
              errBox.textContent = err.message;
              errBox.classList.remove("hidden");
            }
          });
        });
      });
    }
  }

  // ---------------- QR & BARCODE SCANNER (ZXING + CAMERA + IMAGE + USB) ----------------
  let scannerStream = null;
  let scannerTimer = null;
  let zxingReader = null;
  let scannerCallback = null;
  let lastScanCode = "";
  let lastScanTime = 0;

  function extractProductCode(rawCode) {
    const raw = (rawCode || "").trim();
    if (!raw) return "";
    if (raw.startsWith("{") && raw.endsWith("}")) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed.barcode) return String(parsed.barcode).trim();
        if (parsed.product_id) return String(parsed.product_id).trim();
        if (parsed.id) return String(parsed.id).trim();
      } catch (_) {}
    }
    const kv = raw.match(/^(?:barcode|product_id|id)\s*[:=]\s*(.+)$/i);
    if (kv) return kv[1].trim();
    return raw;
  }

  function findProductFromScan(rawCode) {
    const clean = extractProductCode(rawCode).toLowerCase();
    if (!clean) return null;
    return state.products.find(
      (p) => p.barcode.toLowerCase() === clean || String(p.id) === clean
    ) || null;
  }

  async function openSmartQrScanner() {
    if (state.products.length === 0) {
      try {
        const prodRes = await api("/api/products");
        state.products = prodRes.products;
        state.categories = prodRes.categories;
      } catch (err) {
        toast(err.message, "error");
        return;
      }
    }

    openBarcodeScanner({
      title: "QR Code & Barcode Scanner",
      continuous: state.view === "billing",
      onScan: async (rawCode) => {
        const text = rawCode.trim();
        if (!text) return false;

        // 1. UPI QR code detection
        if (text.toLowerCase().startsWith("upi://pay")) {
          try {
            const url = new URL(text);
            const pa = url.searchParams.get("pa") || "UPI ID";
            const pn = url.searchParams.get("pn") || "";
            const am = url.searchParams.get("am");
            toast(`UPI QR: ${pn ? pn + " (" + pa + ")" : pa}${am ? " · ₹" + am : ""}`, "info");
            return { ok: true, message: `UPI QR detected: ${pn || pa} (${pa})${am ? ` · ₹${am}` : ""}` };
          } catch (_) {}
        }

        // 2. Bill receipt QR / number lookup (e.g. INV-20261212-0001)
        if (/^INV-\d{8}-\d+$/i.test(text)) {
          try {
            const res = await api(`/api/bills?q=${encodeURIComponent(text)}`);
            const found = (res.bills || []).find((b) => b.bill_no.toUpperCase() === text.toUpperCase());
            if (found) {
              closeBarcodeScanner();
              await openReceiptModal(found.id);
              return { ok: true, message: `Opened receipt ${found.bill_no}` };
            }
          } catch (_) {}
        }

        // 3. Product QR / Barcode lookup -> add to billing cart
        const prod = findProductFromScan(text);
        if (prod) {
          addProductToCart(prod, 1);
          toast(`Added ${prod.name} to bill`, "success");
          if (state.view !== "billing") {
            closeBarcodeScanner();
            await switchView("billing");
          }
          return { ok: true, message: `Added: ${prod.name} (${formatINR(prod.selling_rate)} / ${prod.unit})` };
        }

        toast(`No matching product or bill for "${text}".`, "error");
        return false;
      },
    });
  }

  function openProductQrModal(product) {
    let svgMarkup = "";
    if (window.ZXing && typeof window.ZXing.BrowserQRCodeSvgWriter === "function") {
      try {
        const writer = new window.ZXing.BrowserQRCodeSvgWriter();
        const svgEl = writer.write(product.barcode, 220, 220);
        svgMarkup = svgEl.outerHTML;
      } catch (_) {}
    }

    openModal(
      `Product QR Code — ${product.name}`,
      `
      <div class="qr-label-card" id="qr-label-print-card">
        <strong style="font-size:1.05rem">${esc(product.name)}</strong>
        <div class="money" style="font-size:1.1rem;font-weight:700;color:var(--primary-hover)">${formatINR(product.selling_rate)} / ${esc(product.unit)}</div>
        ${svgMarkup || `<div class="alert alert-warning">QR generator unavailable.</div>`}
        <code class="num" style="font-size:0.9rem">${esc(product.barcode)}</code>
        <span class="small muted">${esc((state.store && state.store.name) || "Chotelal Kirana Store")}</span>
      </div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px">
        <button type="button" class="btn btn-outline" id="qr-lbl-close">Close</button>
        <button type="button" class="btn btn-primary" id="qr-lbl-print">Print QR Label</button>
      </div>
      `
    );
    document.getElementById("qr-lbl-close").addEventListener("click", closeModal);
    document.getElementById("qr-lbl-print").addEventListener("click", () => {
      const cardHtml = document.getElementById("qr-label-print-card").outerHTML;
      document.getElementById("print-receipt-area").innerHTML = `<div class="receipt-paper" style="text-align:center">${cardHtml}</div>`;
      window.print();
    });
  }

  function playScanBeep() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = 1046;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      setTimeout(() => {
        osc.stop();
        ctx.close().catch(() => {});
      }, 95);
    } catch (_) {}
  }

  async function openBarcodeScanner({ title, continuous, onScan }) {
    closeBarcodeScanner();
    scannerCallback = onScan;
    lastScanCode = "";
    lastScanTime = 0;

    document.getElementById("scanner-title").textContent = title || "QR Code & Barcode Scanner";
    document.getElementById("scanner-continuous").checked = Boolean(continuous);
    const manualInp = document.getElementById("scanner-manual-input");
    manualInp.value = "";
    const statusEl = document.getElementById("scanner-status");
    const camWrap = document.getElementById("scanner-camera-wrap");
    const videoEl = document.getElementById("scanner-video");
    const deviceRow = document.getElementById("scanner-device-row");
    const deviceSel = document.getElementById("scanner-device-select");
    const fileInput = document.getElementById("scanner-file-input");
    fileInput.value = "";
    deviceRow.classList.add("hidden");
    document.getElementById("scanner-overlay").classList.remove("hidden");

    const manualForm = document.getElementById("scanner-manual-form");
    manualForm.onsubmit = (e) => {
      e.preventDefault();
      const code = manualInp.value.trim();
      if (!code) return;
      handleDetectedBarcode(code);
      manualInp.value = "";
      manualInp.focus();
    };

    fileInput.onchange = async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      try {
        statusEl.className = "alert alert-info";
        statusEl.textContent = "Reading QR / barcode from image...";
        if (window.ZXing && typeof window.ZXing.BrowserMultiFormatReader === "function") {
          const imgReader = new window.ZXing.BrowserMultiFormatReader();
          const result = await imgReader.decodeFromImageUrl(url);
          if (result && result.getText) {
            await handleDetectedBarcode(result.getText());
            return;
          }
        }
        if (typeof window.BarcodeDetector === "function") {
          const bmp = await createImageBitmap(file);
          const det = new window.BarcodeDetector({
            formats: ["qr_code", "ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf"],
          });
          const res = await det.detect(bmp);
          if (res && res.length > 0 && res[0].rawValue) {
            await handleDetectedBarcode(res[0].rawValue);
            return;
          }
        }
        statusEl.className = "alert alert-danger";
        statusEl.textContent = "Could not detect a QR code or barcode in that image.";
      } catch (_) {
        statusEl.className = "alert alert-danger";
        statusEl.textContent = "No readable QR code or barcode found in the selected image.";
      } finally {
        URL.revokeObjectURL(url);
        fileInput.value = "";
      }
    };

    const hasZxing = Boolean(window.ZXing && typeof window.ZXing.BrowserMultiFormatReader === "function");
    const hasNativeDetector = typeof window.BarcodeDetector === "function";
    const hasMedia = navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function";

    if (!hasMedia || (!hasZxing && !hasNativeDetector)) {
      camWrap.classList.add("hidden");
      statusEl.className = "alert alert-warning";
      statusEl.textContent = "Live camera unavailable. Upload a QR/barcode image, use a USB scanner, or type the code below.";
      manualInp.focus();
      return;
    }

    camWrap.classList.remove("hidden");
    statusEl.className = "alert alert-info";
    statusEl.textContent = "Starting camera for QR & barcode scanning...";

    if (hasZxing) {
      try {
        zxingReader = new window.ZXing.BrowserMultiFormatReader();
        let selectedDeviceId = null;
        if (typeof zxingReader.listVideoInputDevices === "function") {
          const devices = await zxingReader.listVideoInputDevices();
          if (devices && devices.length > 0) {
            const backCam = devices.find((d) => /back|rear|environment/i.test(d.label || ""));
            selectedDeviceId = (backCam || devices[0]).deviceId;
            if (devices.length > 1) {
              deviceSel.innerHTML = devices
                .map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === selectedDeviceId ? "selected" : ""}>${esc(d.label || `Camera ${i + 1}`)}</option>`)
                .join("");
              deviceRow.classList.remove("hidden");
              deviceSel.onchange = async () => {
                if (!zxingReader) return;
                zxingReader.reset();
                await zxingReader.decodeFromVideoDevice(deviceSel.value, videoEl, (result) => {
                  if (result && result.getText) {
                    const code = (result.getText() || "").trim();
                    if (code) handleDetectedBarcode(code);
                  }
                });
              };
            }
          }
        }

        await zxingReader.decodeFromVideoDevice(selectedDeviceId, videoEl, (result) => {
          if (result && result.getText) {
            const code = (result.getText() || "").trim();
            if (code) handleDetectedBarcode(code);
          }
        });
        statusEl.textContent = "Point camera at a QR code or barcode (or upload image / type below).";
        return;
      } catch (err) {
        if (zxingReader) {
          try { zxingReader.reset(); } catch (_) {}
          zxingReader = null;
        }
        if (!hasNativeDetector) {
          camWrap.classList.add("hidden");
          statusEl.className = "alert alert-warning";
          statusEl.textContent = `Camera not started (${err.message || "permission denied"}). Upload an image, use USB scanner, or type below.`;
          manualInp.focus();
          return;
        }
      }
    }

    // Native BarcodeDetector fallback
    try {
      scannerStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      videoEl.srcObject = scannerStream;
      await videoEl.play();
      statusEl.textContent = "Point camera at a QR code or barcode (or upload image / type below).";

      const detector = new window.BarcodeDetector({
        formats: ["qr_code", "ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf"],
      });

      const scanFrame = async () => {
        if (!scannerStream) return;
        try {
          if (videoEl.readyState >= 2) {
            const barcodes = await detector.detect(videoEl);
            if (barcodes && barcodes.length > 0) {
              const code = (barcodes[0].rawValue || "").trim();
              if (code) handleDetectedBarcode(code);
            }
          }
        } catch (_) {}
        if (scannerStream) {
          scannerTimer = setTimeout(scanFrame, 220);
        }
      };
      scannerTimer = setTimeout(scanFrame, 250);
    } catch (err) {
      camWrap.classList.add("hidden");
      statusEl.className = "alert alert-warning";
      statusEl.textContent = `Camera not started (${err.message || "permission denied"}). Upload an image, use USB scanner, or type below.`;
      manualInp.focus();
    }
  }

  async function handleDetectedBarcode(code) {
    const now = Date.now();
    if (code === lastScanCode && now - lastScanTime < 1400) {
      return;
    }
    lastScanCode = code;
    lastScanTime = now;

    const statusEl = document.getElementById("scanner-status");
    const res = scannerCallback ? await scannerCallback(code) : false;
    const ok = typeof res === "object" && res !== null ? Boolean(res.ok) : Boolean(res);
    const customMsg = typeof res === "object" && res !== null ? res.message : null;
    if (ok) {
      playScanBeep();
      statusEl.className = "alert alert-info";
      statusEl.textContent = customMsg || `Scanned: ${code}`;
      if (!document.getElementById("scanner-continuous").checked) {
        closeBarcodeScanner();
      }
    } else {
      statusEl.className = "alert alert-danger";
      statusEl.textContent = `Code "${code}" did not match any product or bill.`;
    }
  }

  function closeBarcodeScanner() {
    if (scannerTimer) {
      clearTimeout(scannerTimer);
      scannerTimer = null;
    }
    if (zxingReader) {
      try { zxingReader.reset(); } catch (_) {}
      zxingReader = null;
    }
    if (scannerStream) {
      scannerStream.getTracks().forEach((t) => t.stop());
      scannerStream = null;
    }
    const videoEl = document.getElementById("scanner-video");
    if (videoEl) videoEl.srcObject = null;
    const overlay = document.getElementById("scanner-overlay");
    if (overlay) overlay.classList.add("hidden");
    scannerCallback = null;
  }

  // ---------------- BADGE HELPERS ----------------
  function stockBadge(p) {
    if (p.stock_status === "out_of_stock") {
      return `<span class="badge badge-red">Out of Stock</span>`;
    }
    if (p.stock_status === "low_stock") {
      return `<span class="badge badge-amber">Low Stock</span>`;
    }
    return `<span class="badge badge-green">In Stock</span>`;
  }

  function expiryBadge(p) {
    if (p.expiry_status === "expired") {
      return `<span class="badge badge-red">Expired</span>`;
    }
    if (p.expiry_status === "expiring_soon") {
      return `<span class="badge badge-amber">Expiring in ${p.days_to_expiry}d</span>`;
    }
    return `<span class="badge badge-gray">OK</span>`;
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
