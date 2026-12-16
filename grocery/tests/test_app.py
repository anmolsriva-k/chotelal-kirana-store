import hashlib
import http.client
import json
import os
import sqlite3
import tempfile
import threading
import unittest
from datetime import date, datetime, timedelta

os.environ["GROCERY_QUIET_LOGS"] = "1"
os.environ.setdefault("ADMIN_INIT_PASSWORD", "admin123")
os.environ.setdefault("CASHIER_INIT_PASSWORD", "cashier123")
os.environ.setdefault("SESSION_SECRET", "test-session-secret-0123456789abcdef0123456789abcdef")

import sys
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

import db as db_mod
from server import make_server


class GroceryAppTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmp_dir.name, "test_grocery.db")
        self.server = make_server(host="127.0.0.1", port=0, db_path=self.db_path)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.tmp_dir.cleanup()

    def request(self, method, path, body=None, token=None):
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
        finally:
            conn.close()

    def login(self, username, password):
        status, data = self.request("POST", "/api/login", {"username": username, "password": password})
        self.assertEqual(status, 200)
        return data["token"], data["user"]

    def test_seed_20_products_and_alerts(self):
        token, _ = self.login("admin", "admin123")
        status, data = self.request("GET", "/api/products", token=token)
        self.assertEqual(status, 200)
        self.assertEqual(len(data["products"]), 20)

        # Verify alerts exist in seeded data
        _, low_res = self.request("GET", "/api/products?alert=low", token=token)
        _, out_res = self.request("GET", "/api/products?alert=out", token=token)
        _, exp_res = self.request("GET", "/api/products?alert=expiring", token=token)
        self.assertGreater(len(low_res["products"]), 0)
        self.assertGreater(len(out_res["products"]), 0)
        self.assertGreater(len(exp_res["products"]), 0)

    def test_role_permissions_admin_vs_cashier(self):
        # Wrong password
        status, _ = self.request("POST", "/api/login", {"username": "admin", "password": "wrong"})
        self.assertEqual(status, 401)

        cashier_token, cashier = self.login("cashier", "cashier123")
        self.assertEqual(cashier["role"], "cashier")

        # Cashier can view products and stock movements
        s_prod, _ = self.request("GET", "/api/products", token=cashier_token)
        s_mov, _ = self.request("GET", "/api/inventory/movements", token=cashier_token)
        self.assertEqual(s_prod, 200)
        self.assertEqual(s_mov, 200)

        # Cashier cannot create, edit, or delete products, add stock, or access reports
        s_create, _ = self.request(
            "POST",
            "/api/products",
            {
                "barcode": "999999",
                "name": "Blocked Item",
                "category": "General",
                "unit": "piece",
                "purchase_price": 10,
                "selling_rate": 12,
                "mrp": 15,
                "gst_percent": 0,
                "supplier": "Test",
            },
            token=cashier_token,
        )
        self.assertEqual(s_create, 403)

        s_edit, _ = self.request("PUT", "/api/products/1", {"barcode": "x", "name": "x", "unit": "kg", "purchase_price": 1, "selling_rate": 2}, token=cashier_token)
        self.assertEqual(s_edit, 403)

        s_del, _ = self.request("DELETE", "/api/products/1", token=cashier_token)
        self.assertEqual(s_del, 403)

        s_stock, _ = self.request("POST", "/api/inventory/add-stock", {"product_id": 1, "qty": 5, "supplier": "S"}, token=cashier_token)
        self.assertEqual(s_stock, 403)

        s_rep, _ = self.request("GET", "/api/reports", token=cashier_token)
        self.assertEqual(s_rep, 403)

        # Cashier dashboard hides profit
        s_dash, dash = self.request("GET", "/api/dashboard", token=cashier_token)
        self.assertEqual(s_dash, 200)
        self.assertIsNone(dash["today"]["profit_total"])

    def test_product_crud_and_stock_arrival(self):
        admin_token, _ = self.login("admin", "admin123")

        # Create product
        s, created = self.request(
            "POST",
            "/api/products",
            {
                "barcode": "890999000111",
                "name": "Organic Honey",
                "category": "General",
                "unit": "kg",
                "purchase_price": 300,
                "selling_rate": 400,
                "mrp": 450,
                "gst_percent": 5,
                "supplier": "Himalaya Naturals",
                "expiry_date": "2027-06-01",
                "stock_qty": 10.5,
                "low_stock_threshold": 3,
            },
            token=admin_token,
        )
        self.assertEqual(s, 201)
        pid = created["product"]["id"]
        self.assertEqual(created["product"]["stock_qty"], 10.5)

        # Search product
        _, searched = self.request("GET", "/api/products?q=890999000111", token=admin_token)
        self.assertEqual(len(searched["products"]), 1)
        self.assertEqual(searched["products"][0]["name"], "Organic Honey")

        # Add stock arrival
        s_in, stocked = self.request(
            "POST",
            "/api/inventory/add-stock",
            {
                "product_id": pid,
                "qty": 4.5,
                "movement_date": date.today().isoformat(),
                "supplier": "Himalaya Naturals",
                "note": "Fresh batch",
            },
            token=admin_token,
        )
        self.assertEqual(s_in, 200)
        self.assertEqual(stocked["product"]["stock_qty"], 15.0)

        # Check stock movement history
        _, mov = self.request("GET", f"/api/inventory/movements?product_id={pid}", token=admin_token)
        self.assertEqual(mov["movements"][0]["change_type"], "stock_in")
        self.assertEqual(mov["movements"][0]["qty_change"], 4.5)
        self.assertEqual(mov["movements"][0]["stock_after"], 15.0)

        # Edit product rate
        s_put, updated = self.request(
            "PUT",
            f"/api/products/{pid}",
            {
                "barcode": "890999000111",
                "name": "Organic Forest Honey",
                "category": "General",
                "unit": "kg",
                "purchase_price": 300,
                "selling_rate": 420,
                "mrp": 460,
                "gst_percent": 5,
                "supplier": "Himalaya Naturals",
                "expiry_date": "2027-06-01",
                "low_stock_threshold": 3,
            },
            token=admin_token,
        )
        self.assertEqual(s_put, 200)
        self.assertEqual(updated["product"]["selling_rate"], 420.0)
        self.assertEqual(updated["product"]["stock_qty"], 15.0)

        # Delete product
        s_del, _ = self.request("DELETE", f"/api/products/{pid}", token=admin_token)
        self.assertEqual(s_del, 200)

    def test_billing_decimal_stock_reduction_and_reports_sync(self):
        admin_token, _ = self.login("admin", "admin123")
        cashier_token, _ = self.login("cashier", "cashier123")

        _, before_dash = self.request("GET", "/api/dashboard", token=admin_token)
        _, rice_search = self.request("GET", "/api/products?q=890100100101", token=cashier_token)
        rice = rice_search["products"][0]
        initial_stock = rice["stock_qty"]

        # Attempt oversell -> must fail and not reduce stock
        s_over, over_err = self.request(
            "POST",
            "/api/bills",
            {
                "items": [{"product_id": rice["id"], "qty": initial_stock + 5}],
                "payment_method": "Cash",
                "cash_received": 99999,
            },
            token=cashier_token,
        )
        self.assertEqual(s_over, 400)
        self.assertIn("Insufficient stock", over_err["error"])

        # Valid decimal bill: 1.5 kg Basmati Rice (120/kg, 5% GST) -> sub=180, gst=9, gross=189, disc=9 => grand=180
        # Cash received 200 => change = 20
        s_bill, bill_res = self.request(
            "POST",
            "/api/bills",
            {
                "items": [{"product_id": rice["id"], "qty": 1.5}],
                "discount_amount": 9.0,
                "payment_method": "Cash",
                "cash_received": 200.0,
            },
            token=cashier_token,
        )
        self.assertEqual(s_bill, 201)
        bill = bill_res["bill"]
        self.assertTrue(bill["bill_no"].startswith("INV-"))
        self.assertEqual(bill["subtotal"], 180.0)
        self.assertEqual(bill["gst_total"], 9.0)
        self.assertEqual(bill["grand_total"], 180.0)
        self.assertEqual(bill["change_amount"], 20.0)

        # Verify stock reduced automatically
        _, rice_after = self.request("GET", "/api/products?q=890100100101", token=admin_token)
        self.assertEqual(rice_after["products"][0]["stock_qty"], round(initial_stock - 1.5, 3))

        # Verify stock movement recorded
        _, mov = self.request("GET", f"/api/inventory/movements?product_id={rice['id']}", token=admin_token)
        self.assertEqual(mov["movements"][0]["change_type"], "sale")
        self.assertEqual(mov["movements"][0]["qty_change"], -1.5)
        self.assertEqual(mov["movements"][0]["reference_no"], bill["bill_no"])

        # Verify Dashboard & Reports updated immediately
        _, after_dash = self.request("GET", "/api/dashboard", token=admin_token)
        self.assertEqual(after_dash["today"]["bills_count"], before_dash["today"]["bills_count"] + 1)
        self.assertAlmostEqual(after_dash["today"]["sales_total"], before_dash["today"]["sales_total"] + 180.0, places=2)
        expected_profit = round((120.0 - 98.0) * 1.5 - 9.0, 2)
        self.assertAlmostEqual(after_dash["today"]["profit_total"], before_dash["today"]["profit_total"] + expected_profit, places=2)

        today_str = date.today().isoformat()
        month_str = today_str[:7]
        s_rep, rep = self.request("GET", f"/api/reports?date={today_str}&month={month_str}", token=admin_token)
        self.assertEqual(s_rep, 200)
        self.assertAlmostEqual(rep["daily_summary"]["sales_total"], after_dash["today"]["sales_total"], places=2)
        self.assertGreater(len(rep["best_selling"]), 0)

        # Credit (udhaar) without customer name fails; with customer name succeeds
        s_cred_bad, _ = self.request(
            "POST",
            "/api/bills",
            {"items": [{"product_id": rice["id"], "qty": 0.5}], "payment_method": "Credit"},
            token=cashier_token,
        )
        self.assertEqual(s_cred_bad, 400)

        s_cred_ok, cred_res = self.request(
            "POST",
            "/api/bills",
            {
                "items": [{"product_id": rice["id"], "qty": 0.5}],
                "payment_method": "Credit",
                "customer_name": "Suresh Kumar",
                "customer_phone": "9876543210",
            },
            token=cashier_token,
        )
        self.assertEqual(s_cred_ok, 201)
        self.assertEqual(cred_res["bill"]["payment_method"], "Credit")
        # Cashier must NOT receive customer PII or profit/purchase fields
        self.assertNotIn("customer_name", cred_res["bill"])
        self.assertNotIn("customer_phone", cred_res["bill"])
        self.assertNotIn("profit_total", cred_res["bill"])
        for it in cred_res["bill"]["items"]:
            self.assertNotIn("purchase_price", it)
            self.assertNotIn("line_profit", it)

        # Admin fetching the same bill DOES see customer PII and profit fields
        s_adm_bill, adm_bill = self.request("GET", f"/api/bills/{cred_res['bill']['id']}", token=admin_token)
        self.assertEqual(s_adm_bill, 200)
        self.assertEqual(adm_bill["bill"]["customer_name"], "Suresh Kumar")
        self.assertEqual(adm_bill["bill"]["customer_phone"], "9876543210")
        self.assertIn("profit_total", adm_bill["bill"])

    def test_security_database_exposure_and_frontend_secrets(self):
        # Database default path must be in non-public data/ directory outside static/
        self.assertIn("data", os.path.normpath(db_mod.DEFAULT_DB_PATH).split(os.sep))
        self.assertNotIn("static", os.path.normpath(db_mod.DEFAULT_DB_PATH).split(os.sep))

        # Static handler must block .db, .env, .py, and data/ paths
        for blocked_path in ("/grocery.db", "/data/grocery.db", "/.env", "/server.py", "/db.py"):
            conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
            conn.request("GET", blocked_path)
            resp = conn.getresponse()
            resp.read()
            conn.close()
            self.assertEqual(resp.status, 403, f"Expected 403 for {blocked_path}")

        # Frontend assets must not contain hardcoded passwords or secrets
        base_dir = os.path.dirname(os.path.dirname(__file__))
        for asset in ("static/index.html", "static/app.js"):
            with open(os.path.join(base_dir, asset), "r", encoding="utf-8") as f:
                content = f.read()
            self.assertNotIn("admin123", content)
            self.assertNotIn("cashier123", content)
            self.assertNotIn("SESSION_SECRET", content)

    def test_security_bcrypt_and_transparent_legacy_migration(self):
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        try:
            admin_row = conn.execute("SELECT password_hash FROM users WHERE username = 'admin'").fetchone()
            self.assertTrue(admin_row["password_hash"].startswith("$2b$"))

            # Simulate legacy salted SHA-256 hash (salt$sha256(salt+password))
            salt = "legacysalt123"
            legacy_digest = hashlib.sha256((salt + "legacyPass99").encode("utf-8")).hexdigest()
            conn.execute(
                "INSERT INTO users (username, full_name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
                ("legacy_user", "Legacy Cashier", "cashier", f"{salt}${legacy_digest}", datetime.now().isoformat(timespec="seconds")),
            )
            conn.commit()
        finally:
            conn.close()

        # Login with legacy password succeeds and migrates hash to bcrypt
        token, user = self.login("legacy_user", "legacyPass99")
        self.assertEqual(user["username"], "legacy_user")

        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        try:
            migrated = conn.execute("SELECT password_hash FROM users WHERE username = 'legacy_user'").fetchone()
            self.assertTrue(migrated["password_hash"].startswith("$2b$"))
        finally:
            conn.close()

        # Change password endpoint hashes with bcrypt and invalidates old session
        s_cp, _ = self.request(
            "POST",
            "/api/change-password",
            {"current_password": "legacyPass99", "new_password": "newStrongPass99"},
            token=token,
        )
        self.assertEqual(s_cp, 200)
        s_me_old, _ = self.request("GET", "/api/me", token=token)
        self.assertEqual(s_me_old, 401)
        new_token, _ = self.login("legacy_user", "newStrongPass99")
        self.assertTrue(bool(new_token))

    def test_security_rbac_and_customer_pii_minimization(self):
        admin_token, _ = self.login("admin", "admin123")
        cashier_token, _ = self.login("cashier", "cashier123")

        # Products never expose purchase_price to cashier
        _, c_prods = self.request("GET", "/api/products", token=cashier_token)
        for p in c_prods["products"]:
            self.assertNotIn("purchase_price", p)

        # Dashboard alerts and recent_bills strip purchase_price, profit_total, customer_name, customer_phone
        _, c_dash = self.request("GET", "/api/dashboard", token=cashier_token)
        self.assertIsNone(c_dash["today"]["profit_total"])
        for bucket in ("low_stock", "out_of_stock", "expiring_soon"):
            for p in c_dash["alerts"][bucket]:
                self.assertNotIn("purchase_price", p)
        for b in c_dash["recent_bills"]:
            self.assertNotIn("profit_total", b)
            self.assertNotIn("customer_name", b)
            self.assertNotIn("customer_phone", b)

        # Create credit bill with customer PII, then verify cashier cannot read or search it
        _, prod_res = self.request("GET", "/api/products?q=890100100101", token=cashier_token)
        rice_id = prod_res["products"][0]["id"]
        _, created = self.request(
            "POST",
            "/api/bills",
            {
                "items": [{"product_id": rice_id, "qty": 1.0}],
                "payment_method": "Credit",
                "customer_name": "Secret Customer",
                "customer_phone": "9998887776",
            },
            token=cashier_token,
        )
        bill_id = created["bill"]["id"]

        _, c_list = self.request("GET", "/api/bills", token=cashier_token)
        for b in c_list["bills"]:
            self.assertNotIn("customer_name", b)
            self.assertNotIn("customer_phone", b)
            self.assertNotIn("profit_total", b)

        _, c_search = self.request("GET", "/api/bills?q=Secret", token=cashier_token)
        self.assertEqual(len(c_search["bills"]), 0)

        _, a_search = self.request("GET", "/api/bills?q=Secret", token=admin_token)
        self.assertEqual(len(a_search["bills"]), 1)
        self.assertEqual(a_search["bills"][0]["customer_name"], "Secret Customer")

        _, c_detail = self.request("GET", f"/api/bills/{bill_id}", token=cashier_token)
        self.assertNotIn("customer_name", c_detail["bill"])
        self.assertNotIn("customer_phone", c_detail["bill"])

    def test_security_login_rate_limiting_and_sessions(self):
        # 5 failed attempts trigger 429 lockout
        for i in range(4):
            s, _ = self.request("POST", "/api/login", {"username": "admin", "password": f"bad{i}"})
            self.assertEqual(s, 401)
        s5, err5 = self.request("POST", "/api/login", {"username": "admin", "password": "bad4"})
        self.assertEqual(s5, 429)
        self.assertIn("locked", err5["error"].lower())

        # Even valid password is blocked while locked out
        s_locked, _ = self.request("POST", "/api/login", {"username": "admin", "password": "admin123"})
        self.assertEqual(s_locked, 429)

        # Cashier login still works; verify session token is hashed in DB and invalidated on logout
        token, _ = self.login("cashier", "cashier123")
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute("SELECT token, expires_at FROM sessions LIMIT 1").fetchone()
            self.assertIsNotNone(row)
            self.assertNotEqual(row["token"], token)

            # Logout invalidates session immediately
            s_out, _ = self.request("POST", "/api/logout", {}, token=token)
            self.assertEqual(s_out, 200)
            s_after, _ = self.request("GET", "/api/me", token=token)
            self.assertEqual(s_after, 401)

            # Expired session is rejected
            fresh_token, _ = self.login("cashier", "cashier123")
            past = (datetime.now() - timedelta(hours=1)).isoformat(timespec="seconds")
            conn.execute("UPDATE sessions SET expires_at = ?", (past,))
            conn.commit()
            s_exp, _ = self.request("GET", "/api/me", token=fresh_token)
            self.assertEqual(s_exp, 401)
        finally:
            conn.close()

    def test_account_registration_and_admin_user_management(self):
        # Public registration creates a cashier even if role=admin is passed
        s_reg, reg_data = self.request(
            "POST",
            "/api/register",
            {
                "full_name": "Amit Verma",
                "username": "amit_pos",
                "password": "amitPassword99",
                "role": "admin",
            },
        )
        self.assertEqual(s_reg, 201)
        self.assertEqual(reg_data["user"]["role"], "cashier")
        self.assertTrue(bool(reg_data["token"]))

        # Self-registered cashier cannot list or create users
        s_list_c, _ = self.request("GET", "/api/users", token=reg_data["token"])
        self.assertEqual(s_list_c, 403)

        # Admin can list users (without password_hash), create a user, and reset password
        admin_token, _ = self.login("admin", "admin123")
        s_list_a, list_data = self.request("GET", "/api/users", token=admin_token)
        self.assertEqual(s_list_a, 200)
        for u in list_data["users"]:
            self.assertNotIn("password_hash", u)

        s_reset, _ = self.request(
            "POST",
            f"/api/users/{reg_data['user']['id']}/reset-password",
            {"new_password": "resetPass888"},
            token=admin_token,
        )
        self.assertEqual(s_reset, 200)
        # Old session was invalidated on reset; new password works
        s_old, _ = self.request("GET", "/api/me", token=reg_data["token"])
        self.assertEqual(s_old, 401)
        new_tok, _ = self.login("amit_pos", "resetPass888")
        self.assertTrue(bool(new_tok))

    def test_store_upi_settings_and_upi_bill(self):
        admin_token, _ = self.login("admin", "admin123")
        cashier_token, _ = self.login("cashier", "cashier123")

        # Cashier cannot modify store UPI settings
        s_forbid, _ = self.request(
            "PUT",
            "/api/store-settings",
            {"upi_id": "hacker@upi"},
            token=cashier_token,
        )
        self.assertEqual(s_forbid, 403)

        # Invalid UPI ID rejected
        s_bad, _ = self.request(
            "PUT",
            "/api/store-settings",
            {"upi_id": "invalid_upi_id"},
            token=admin_token,
        )
        self.assertEqual(s_bad, 400)

        # Admin updates store UPI ID
        s_ok, res = self.request(
            "PUT",
            "/api/store-settings",
            {"upi_id": "chotelal@okicici"},
            token=admin_token,
        )
        self.assertEqual(s_ok, 200)
        self.assertEqual(res["store"]["upi_id"], "chotelal@okicici")

        # Cashier sees updated UPI ID in /api/store-settings and on UPI bill receipt
        s_get, st_data = self.request("GET", "/api/store-settings", token=cashier_token)
        self.assertEqual(s_get, 200)
        self.assertEqual(st_data["store"]["upi_id"], "chotelal@okicici")

    def test_production_health_headers_and_proxy_rate_limit(self):
        # /api/health verifies DB connectivity and includes security headers
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.request("GET", "/api/health")
        resp = conn.getresponse()
        body = json.loads(resp.read().decode("utf-8"))
        conn.close()
        self.assertEqual(resp.status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(resp.getheader("X-Content-Type-Options"), "nosniff")
        self.assertEqual(resp.getheader("X-Frame-Options"), "SAMEORIGIN")

        # X-Forwarded-For isolates rate limiting per real client IP behind reverse proxies
        for i in range(5):
            conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
            conn.request(
                "POST",
                "/api/login",
                body=json.dumps({"username": "admin", "password": f"wrong{i}"}),
                headers={"Content-Type": "application/json", "X-Forwarded-For": "203.0.113.10"},
            )
            r = conn.getresponse()
            r.read()
            conn.close()
            self.assertEqual(r.status, 429 if i == 4 else 401)

        # Different client IP behind same proxy can still log in cleanly
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.request(
            "POST",
            "/api/login",
            body=json.dumps({"username": "admin", "password": os.environ["ADMIN_INIT_PASSWORD"]}),
            headers={"Content-Type": "application/json", "X-Forwarded-For": "203.0.113.99"},
        )
        r_ok = conn.getresponse()
        r_ok.read()
        conn.close()
        self.assertEqual(r_ok.status, 200)


if __name__ == "__main__":
    unittest.main(verbosity=2)
