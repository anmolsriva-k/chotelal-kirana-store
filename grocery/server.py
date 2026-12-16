import json
import mimetypes
import os
import re
import signal
import sqlite3
import sys
from datetime import date, datetime, timedelta
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, Optional, Tuple
from urllib.parse import parse_qs, urlparse

from db import (
    DB_PATH,
    STORE_INFO,
    change_user_password,
    check_login_rate_limit,
    clear_login_failures,
    create_bill_atomic,
    create_session,
    create_user,
    get_bill_detail,
    get_connection,
    get_store_settings,
    get_user_by_token,
    init_db,
    invalidate_session,
    record_failed_login,
    sanitize_bill_for_role,
    serialize_product,
    update_store_settings,
    verify_and_migrate_password,
    verify_password,
)

STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
VALID_UNITS = ("kg", "g", "litre", "packet", "piece")
MAX_BODY_BYTES = 1_048_576


class ProductionHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def parse_float(val: Any, field: str, min_val: Optional[float] = None) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        raise ValueError(f"'{field}' must be a valid number.")
    if min_val is not None and num < min_val:
        raise ValueError(f"'{field}' must be at least {min_val}.")
    return num


class GroceryHandler(BaseHTTPRequestHandler):
    server_version = "GroceryPOS/1.0"
    db_path: str = DB_PATH

    def log_message(self, format: str, *args: Any) -> None:
        if os.environ.get("GROCERY_QUIET_LOGS") == "1":
            return
        # Strip query strings and never log PII, customer names/phones, passwords, or tokens
        sanitized_args = []
        for arg in args:
            if isinstance(arg, str) and "?" in arg and ("GET " in arg or "POST " in arg or "PUT " in arg or "DELETE " in arg):
                sanitized_args.append(arg.split("?", 1)[0] + " HTTP/1.1")
            else:
                sanitized_args.append(arg)
        super().log_message(format, *sanitized_args)

    def send_security_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")

    def get_client_ip(self) -> str:
        xff = self.headers.get("X-Forwarded-For", "").strip()
        if xff:
            first_ip = xff.split(",")[0].strip()
            if first_ip:
                return first_ip
        x_real = self.headers.get("X-Real-IP", "").strip()
        if x_real:
            return x_real
        return self.client_address[0] if self.client_address else "unknown"

    def send_json(self, status: int, data: Any) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_security_headers()
        self.end_headers()
        self.wfile.write(body)

    def send_rate_limited(self, retry_after: int, message: str) -> None:
        body = json.dumps({"error": message, "retry_after": retry_after}, ensure_ascii=False).encode("utf-8")
        self.send_response(HTTPStatus.TOO_MANY_REQUESTS)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Retry-After", str(retry_after))
        self.send_header("Cache-Control", "no-store")
        self.send_security_headers()
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, status: int, message: str) -> None:
        self.send_json(status, {"error": message})

    def read_json_body(self) -> Dict[str, Any]:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ValueError("Invalid Content-Length header.")
        if length <= 0:
            return {}
        if length > MAX_BODY_BYTES:
            raise ValueError("Request body too large.")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("Invalid JSON request body.")
        if not isinstance(data, dict):
            raise ValueError("JSON body must be an object.")
        return data

    def authenticate(self, conn: sqlite3.Connection) -> Optional[Dict[str, Any]]:
        auth_header = self.headers.get("Authorization", "")
        token = ""
        if auth_header.startswith("Bearer "):
            token = auth_header[7:].strip()
        if not token:
            self.send_error_json(HTTPStatus.UNAUTHORIZED, "Authentication required. Please log in.")
            return None
        user = get_user_by_token(conn, token)
        if not user:
            self.send_error_json(HTTPStatus.UNAUTHORIZED, "Session expired or invalid. Please log in again.")
            return None
        return user

    def require_admin(self, user: Dict[str, Any]) -> bool:
        if user.get("role") != "admin":
            self.send_error_json(HTTPStatus.FORBIDDEN, "Admin access required for this action.")
            return False
        return True

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path.startswith("/api/"):
            self.handle_api_get(path, parse_qs(parsed.query))
            return

        self.serve_static(path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if not parsed.path.startswith("/api/"):
            self.send_error_json(HTTPStatus.NOT_FOUND, "Endpoint not found.")
            return
        self.handle_api_post(parsed.path)

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        if not parsed.path.startswith("/api/"):
            self.send_error_json(HTTPStatus.NOT_FOUND, "Endpoint not found.")
            return
        self.handle_api_put(parsed.path)

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        if not parsed.path.startswith("/api/"):
            self.send_error_json(HTTPStatus.NOT_FOUND, "Endpoint not found.")
            return
        self.handle_api_delete(parsed.path)

    def serve_static(self, req_path: str) -> None:
        clean_req = req_path.lstrip("/")
        lower_req = clean_req.lower()
        # Defense-in-depth: never serve database, env, hidden, or source files
        blocked_exts = (".db", ".sqlite", ".sqlite3", ".env", ".py", ".pyc", ".log")
        if (
            any(part.startswith(".") for part in clean_req.split("/") if part)
            or lower_req.endswith(blocked_exts)
            or lower_req.startswith("data/")
        ):
            self.send_error(HTTPStatus.FORBIDDEN)
            return

        rel_path = "index.html" if req_path in ("/", "") else clean_req
        safe_path = os.path.normpath(os.path.join(STATIC_DIR, rel_path))
        if not safe_path.startswith(os.path.normpath(STATIC_DIR)):
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        if not os.path.isfile(safe_path):
            # Fallback to index.html for unknown non-asset paths
            safe_path = os.path.join(STATIC_DIR, "index.html")
        mime, _ = mimetypes.guess_type(safe_path)
        mime = mime or "application/octet-stream"
        if mime.startswith("text/") or mime == "application/javascript":
            mime += "; charset=utf-8"
        with open(safe_path, "rb") as f:
            content = f.read()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_security_headers()
        self.end_headers()
        self.wfile.write(content)

    # ---------------- API GET ----------------
    def handle_api_get(self, path: str, query: Dict[str, list]) -> None:
        conn = get_connection(self.db_path)
        try:
            if path == "/api/health":
                conn.execute("SELECT 1").fetchone()
                self.send_json(HTTPStatus.OK, {"ok": True, "status": "healthy"})
                return

            user = self.authenticate(conn)
            if not user:
                return

            if path == "/api/me":
                self.send_json(HTTPStatus.OK, {"user": user, "store": get_store_settings(conn)})
                return

            if path == "/api/store-settings":
                self.send_json(HTTPStatus.OK, {"store": get_store_settings(conn)})
                return

            if path == "/api/users":
                if not self.require_admin(user):
                    return
                rows = conn.execute(
                    "SELECT id, username, full_name, role, created_at FROM users ORDER BY id ASC"
                ).fetchall()
                self.send_json(HTTPStatus.OK, {"users": [dict(r) for r in rows]})
                return

            if path == "/api/products":
                q = (query.get("q", [""])[0] or "").strip().lower()
                category = (query.get("category", [""])[0] or "").strip()
                alert = (query.get("alert", [""])[0] or "").strip()

                rows = conn.execute(
                    "SELECT * FROM products WHERE is_active = 1 ORDER BY name ASC"
                ).fetchall()
                today_d = date.today()
                products = [serialize_product(r, today_d, role=user["role"]) for r in rows]

                if q:
                    products = [
                        p for p in products
                        if q in p["name"].lower()
                        or q in p["barcode"].lower()
                        or q == str(p["id"])
                        or q in p["category"].lower()
                    ]
                if category and category != "All":
                    products = [p for p in products if p["category"] == category]
                if alert == "low":
                    products = [p for p in products if p["stock_status"] == "low_stock"]
                elif alert == "out":
                    products = [p for p in products if p["stock_status"] == "out_of_stock"]
                elif alert == "expiring":
                    products = [p for p in products if p["expiry_status"] in ("expiring_soon", "expired")]

                categories = sorted({r["category"] for r in rows})
                self.send_json(HTTPStatus.OK, {"products": products, "categories": categories})
                return

            if path == "/api/inventory/movements":
                pid_raw = (query.get("product_id", [""])[0] or "").strip()
                limit_raw = (query.get("limit", ["100"])[0] or "100").strip()
                try:
                    limit = max(1, min(500, int(limit_raw)))
                except ValueError:
                    limit = 100

                if pid_raw:
                    rows = conn.execute(
                        "SELECT * FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT ?",
                        (int(pid_raw), limit),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT * FROM stock_movements ORDER BY id DESC LIMIT ?",
                        (limit,),
                    ).fetchall()
                self.send_json(HTTPStatus.OK, {"movements": [dict(r) for r in rows]})
                return

            if path == "/api/bills":
                q = (query.get("q", [""])[0] or "").strip()
                bill_date = (query.get("date", [""])[0] or "").strip()
                month = (query.get("month", [""])[0] or "").strip()
                payment_method = (query.get("payment_method", [""])[0] or "").strip()

                sql = "SELECT * FROM bills WHERE 1=1"
                params = []
                if q:
                    like = f"%{q.lower()}%"
                    if user["role"] == "admin":
                        sql += " AND (LOWER(bill_no) LIKE ? OR LOWER(COALESCE(customer_name, '')) LIKE ? OR LOWER(cashier_name) LIKE ?)"
                        params.extend([like, like, like])
                    else:
                        sql += " AND (LOWER(bill_no) LIKE ? OR LOWER(cashier_name) LIKE ?)"
                        params.extend([like, like])
                if bill_date:
                    sql += " AND bill_date = ?"
                    params.append(bill_date)
                elif month:
                    sql += " AND substr(bill_date, 1, 7) = ?"
                    params.append(month)
                if payment_method and payment_method != "All":
                    sql += " AND payment_method = ?"
                    params.append(payment_method)
                sql += " ORDER BY id DESC LIMIT 200"

                rows = conn.execute(sql, params).fetchall()
                bills = [sanitize_bill_for_role(dict(r), user["role"]) for r in rows]
                self.send_json(HTTPStatus.OK, {"bills": bills})
                return

            bill_match = re.fullmatch(r"/api/bills/(\d+)", path)
            if bill_match:
                bill_id = int(bill_match.group(1))
                try:
                    detail = get_bill_detail(conn, bill_id)
                except ValueError as e:
                    self.send_error_json(HTTPStatus.NOT_FOUND, str(e))
                    return
                self.send_json(HTTPStatus.OK, {"bill": sanitize_bill_for_role(detail, user["role"])})
                return

            if path == "/api/dashboard":
                today_d = date.today()
                today_str = today_d.isoformat()
                today_stats = conn.execute(
                    """
                    SELECT
                        COUNT(*) AS bills_count,
                        COALESCE(SUM(grand_total), 0) AS sales_total,
                        COALESCE(SUM(profit_total), 0) AS profit_total,
                        COALESCE(SUM(gst_total), 0) AS gst_total
                    FROM bills WHERE bill_date = ?
                    """,
                    (today_str,),
                ).fetchone()

                product_rows = conn.execute(
                    "SELECT * FROM products WHERE is_active = 1 ORDER BY name ASC"
                ).fetchall()
                products = [serialize_product(r, today_d, role=user["role"]) for r in product_rows]
                low_stock = [p for p in products if p["stock_status"] == "low_stock"]
                out_of_stock = [p for p in products if p["stock_status"] == "out_of_stock"]
                expiring_soon = [p for p in products if p["expiry_status"] in ("expiring_soon", "expired")]

                recent_bills_rows = conn.execute(
                    "SELECT * FROM bills ORDER BY id DESC LIMIT 8"
                ).fetchall()
                recent_bills = [sanitize_bill_for_role(dict(r), user["role"]) for r in recent_bills_rows]

                resp = {
                    "today": {
                        "date": today_str,
                        "bills_count": int(today_stats["bills_count"]),
                        "sales_total": round(float(today_stats["sales_total"]), 2),
                        "profit_total": round(float(today_stats["profit_total"]), 2) if user["role"] == "admin" else None,
                        "gst_total": round(float(today_stats["gst_total"]), 2),
                    },
                    "counts": {
                        "total_products": len(products),
                        "low_stock": len(low_stock),
                        "out_of_stock": len(out_of_stock),
                        "expiring_soon": len(expiring_soon),
                    },
                    "alerts": {
                        "low_stock": low_stock[:10],
                        "out_of_stock": out_of_stock[:10],
                        "expiring_soon": expiring_soon[:10],
                    },
                    "recent_bills": recent_bills,
                }
                self.send_json(HTTPStatus.OK, resp)
                return

            if path == "/api/reports":
                if not self.require_admin(user):
                    return

                today_d = date.today()
                report_date = (query.get("date", [today_d.isoformat()])[0] or today_d.isoformat()).strip()
                report_month = (query.get("month", [today_d.strftime("%Y-%m")])[0] or today_d.strftime("%Y-%m")).strip()

                daily_summary = conn.execute(
                    """
                    SELECT
                        COUNT(*) AS bills_count,
                        COALESCE(SUM(subtotal), 0) AS subtotal,
                        COALESCE(SUM(gst_total), 0) AS gst_total,
                        COALESCE(SUM(discount_amount), 0) AS discount_total,
                        COALESCE(SUM(grand_total), 0) AS sales_total,
                        COALESCE(SUM(profit_total), 0) AS profit_total
                    FROM bills WHERE bill_date = ?
                    """,
                    (report_date,),
                ).fetchone()

                monthly_summary = conn.execute(
                    """
                    SELECT
                        COUNT(*) AS bills_count,
                        COALESCE(SUM(subtotal), 0) AS subtotal,
                        COALESCE(SUM(gst_total), 0) AS gst_total,
                        COALESCE(SUM(discount_amount), 0) AS discount_total,
                        COALESCE(SUM(grand_total), 0) AS sales_total,
                        COALESCE(SUM(profit_total), 0) AS profit_total
                    FROM bills WHERE substr(bill_date, 1, 7) = ?
                    """,
                    (report_month,),
                ).fetchone()

                daily_breakdown = conn.execute(
                    """
                    SELECT
                        bill_date,
                        COUNT(*) AS bills_count,
                        COALESCE(SUM(grand_total), 0) AS sales_total,
                        COALESCE(SUM(profit_total), 0) AS profit_total,
                        COALESCE(SUM(gst_total), 0) AS gst_total
                    FROM bills
                    WHERE substr(bill_date, 1, 7) = ?
                    GROUP BY bill_date
                    ORDER BY bill_date DESC
                    """,
                    (report_month,),
                ).fetchall()

                payment_breakdown = conn.execute(
                    """
                    SELECT
                        payment_method,
                        COUNT(*) AS bills_count,
                        COALESCE(SUM(grand_total), 0) AS sales_total
                    FROM bills
                    WHERE substr(bill_date, 1, 7) = ?
                    GROUP BY payment_method
                    ORDER BY sales_total DESC
                    """,
                    (report_month,),
                ).fetchall()

                best_selling = conn.execute(
                    """
                    SELECT
                        bi.product_id,
                        bi.product_name,
                        bi.unit,
                        ROUND(SUM(bi.qty), 3) AS total_qty,
                        ROUND(SUM(bi.line_total), 2) AS total_revenue,
                        ROUND(SUM(bi.line_profit), 2) AS total_profit,
                        COUNT(DISTINCT bi.bill_id) AS bill_appearances
                    FROM bill_items bi
                    JOIN bills b ON b.id = bi.bill_id
                    WHERE substr(b.bill_date, 1, 7) = ?
                    GROUP BY bi.product_id, bi.product_name, bi.unit
                    ORDER BY total_revenue DESC
                    LIMIT 15
                    """,
                    (report_month,),
                ).fetchall()

                self.send_json(
                    HTTPStatus.OK,
                    {
                        "date": report_date,
                        "month": report_month,
                        "daily_summary": {k: round(float(daily_summary[k]), 2) if k != "bills_count" else int(daily_summary[k]) for k in daily_summary.keys()},
                        "monthly_summary": {k: round(float(monthly_summary[k]), 2) if k != "bills_count" else int(monthly_summary[k]) for k in monthly_summary.keys()},
                        "daily_breakdown": [dict(r) for r in daily_breakdown],
                        "payment_breakdown": [dict(r) for r in payment_breakdown],
                        "best_selling": [dict(r) for r in best_selling],
                    },
                )
                return

            self.send_error_json(HTTPStatus.NOT_FOUND, "Endpoint not found.")
        finally:
            conn.close()

    # ---------------- API POST ----------------
    def handle_api_post(self, path: str) -> None:
        conn = get_connection(self.db_path)
        try:
            try:
                body = self.read_json_body()
            except ValueError as e:
                self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                return

            if path == "/api/login":
                username = (body.get("username") or "").strip().lower()
                password = body.get("password") or ""
                if not username or not password:
                    self.send_error_json(HTTPStatus.BAD_REQUEST, "Username and password are required.")
                    return

                client_ip = self.get_client_ip()
                retry_after = check_login_rate_limit(conn, client_ip, username)
                if retry_after is not None:
                    self.send_rate_limited(
                        retry_after,
                        f"Too many failed login attempts. Please wait {retry_after} seconds before trying again.",
                    )
                    return

                row = conn.execute("SELECT * FROM users WHERE LOWER(username) = ?", (username,)).fetchone()
                if not row or not verify_and_migrate_password(conn, row, password):
                    locked_for = record_failed_login(conn, client_ip, username)
                    if locked_for is not None:
                        self.send_rate_limited(
                            locked_for,
                            f"Too many failed login attempts. Account temporarily locked for {locked_for} seconds.",
                        )
                    else:
                        self.send_error_json(HTTPStatus.UNAUTHORIZED, "Invalid username or password.")
                    return

                clear_login_failures(conn, client_ip, username)
                token = create_session(conn, row["id"])
                user = {
                    "id": row["id"],
                    "username": row["username"],
                    "full_name": row["full_name"],
                    "role": row["role"],
                }
                self.send_json(HTTPStatus.OK, {"token": token, "user": user, "store": get_store_settings(conn)})
                return

            if path == "/api/register":
                client_ip = self.get_client_ip()
                retry_after = check_login_rate_limit(conn, client_ip, "__register__")
                if retry_after is not None:
                    self.send_rate_limited(
                        retry_after,
                        f"Too many registration attempts. Please wait {retry_after} seconds.",
                    )
                    return
                try:
                    # Public signup always assigns the least-privilege 'cashier' role
                    new_user = create_user(
                        conn,
                        body.get("username") or "",
                        body.get("full_name") or "",
                        "cashier",
                        body.get("password") or "",
                    )
                except sqlite3.IntegrityError:
                    record_failed_login(conn, client_ip, "__register__")
                    self.send_error_json(HTTPStatus.CONFLICT, "Username already exists.")
                    return
                except ValueError as e:
                    self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                    return
                token = create_session(conn, new_user["id"])
                self.send_json(HTTPStatus.CREATED, {"token": token, "user": new_user, "store": get_store_settings(conn)})
                return

            user = self.authenticate(conn)
            if not user:
                return

            if path == "/api/logout":
                auth_header = self.headers.get("Authorization", "")
                if auth_header.startswith("Bearer "):
                    token = auth_header[7:].strip()
                    invalidate_session(conn, token)
                self.send_json(HTTPStatus.OK, {"ok": True})
                return

            if path == "/api/change-password":
                current_pw = body.get("current_password") or ""
                new_pw = body.get("new_password") or ""
                row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
                if not row or not verify_password(current_pw, row["password_hash"]):
                    self.send_error_json(HTTPStatus.UNAUTHORIZED, "Current password is incorrect.")
                    return
                try:
                    change_user_password(conn, user["id"], new_pw)
                except ValueError as e:
                    self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                    return
                self.send_json(HTTPStatus.OK, {"ok": True})
                return

            if path == "/api/users":
                if not self.require_admin(user):
                    return
                try:
                    new_user = create_user(
                        conn,
                        body.get("username") or "",
                        body.get("full_name") or "",
                        body.get("role") or "cashier",
                        body.get("password") or "",
                    )
                except sqlite3.IntegrityError:
                    self.send_error_json(HTTPStatus.CONFLICT, "Username already exists.")
                    return
                except ValueError as e:
                    self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                    return
                self.send_json(HTTPStatus.CREATED, {"user": new_user})
                return

            reset_match = re.fullmatch(r"/api/users/(\d+)/reset-password", path)
            if reset_match:
                if not self.require_admin(user):
                    return
                target_id = int(reset_match.group(1))
                target_row = conn.execute("SELECT id FROM users WHERE id = ?", (target_id,)).fetchone()
                if not target_row:
                    self.send_error_json(HTTPStatus.NOT_FOUND, "User not found.")
                    return
                try:
                    change_user_password(conn, target_id, body.get("new_password") or "")
                except ValueError as e:
                    self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                    return
                self.send_json(HTTPStatus.OK, {"ok": True})
                return

            if path == "/api/products":
                if not self.require_admin(user):
                    return
                try:
                    data = self._validate_product_payload(body, is_create=True)
                except ValueError as e:
                    self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                    return

                now_iso = datetime.now().isoformat(timespec="seconds")
                today_str = date.today().isoformat()
                try:
                    with conn:
                        cur = conn.execute(
                            """
                            INSERT INTO products (
                                barcode, name, category, unit, purchase_price, selling_rate, mrp,
                                gst_percent, supplier, expiry_date, stock_qty, low_stock_threshold,
                                is_active, created_at, updated_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                            """,
                            (
                                data["barcode"], data["name"], data["category"], data["unit"],
                                data["purchase_price"], data["selling_rate"], data["mrp"],
                                data["gst_percent"], data["supplier"], data["expiry_date"],
                                data["stock_qty"], data["low_stock_threshold"], now_iso, now_iso,
                            ),
                        )
                        pid = cur.lastrowid
                        if data["stock_qty"] > 0:
                            conn.execute(
                                """
                                INSERT INTO stock_movements (
                                    product_id, product_name, unit, change_type, qty_change,
                                    stock_before, stock_after, movement_date, supplier, reference_no, note, user_name, created_at
                                ) VALUES (?, ?, ?, 'opening', ?, 0, ?, ?, ?, 'NEW-ITEM', 'Initial stock added on product creation', ?, ?)
                                """,
                                (pid, data["name"], data["unit"], data["stock_qty"], data["stock_qty"], today_str, data["supplier"], user["full_name"], now_iso),
                            )
                except sqlite3.IntegrityError:
                    self.send_error_json(HTTPStatus.CONFLICT, f"A product with barcode '{data['barcode']}' already exists.")
                    return

                row = conn.execute("SELECT * FROM products WHERE id = ?", (pid,)).fetchone()
                self.send_json(HTTPStatus.CREATED, {"product": serialize_product(row)})
                return

            if path == "/api/inventory/add-stock":
                if not self.require_admin(user):
                    return
                try:
                    pid = int(body.get("product_id"))
                    qty = round(parse_float(body.get("qty"), "qty"), 3)
                    if qty <= 0:
                        raise ValueError("Quantity added must be greater than zero.")
                    movement_date = (body.get("movement_date") or date.today().isoformat()).strip()
                    date.fromisoformat(movement_date)
                    supplier = (body.get("supplier") or "").strip()
                    if not supplier:
                        raise ValueError("Supplier name is required when adding stock.")
                    note = (body.get("note") or "").strip() or "New stock arrival"
                    new_purchase_price = body.get("purchase_price")
                    parsed_pp = parse_float(new_purchase_price, "purchase_price", 0.0) if new_purchase_price not in (None, "") else None
                except (TypeError, ValueError) as e:
                    self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                    return

                now_iso = datetime.now().isoformat(timespec="seconds")
                with conn:
                    row = conn.execute("SELECT * FROM products WHERE id = ? AND is_active = 1", (pid,)).fetchone()
                    if not row:
                        self.send_error_json(HTTPStatus.NOT_FOUND, "Product not found.")
                        return
                    before = round(float(row["stock_qty"]), 3)
                    after = round(before + qty, 3)
                    pp = parsed_pp if parsed_pp is not None else float(row["purchase_price"])
                    conn.execute(
                        "UPDATE products SET stock_qty = ?, supplier = ?, purchase_price = ?, updated_at = ? WHERE id = ?",
                        (after, supplier, pp, now_iso, pid),
                    )
                    conn.execute(
                        """
                        INSERT INTO stock_movements (
                            product_id, product_name, unit, change_type, qty_change,
                            stock_before, stock_after, movement_date, supplier, reference_no, note, user_name, created_at
                        ) VALUES (?, ?, ?, 'stock_in', ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (pid, row["name"], row["unit"], qty, before, after, movement_date, supplier, f"GRN-{movement_date.replace('-', '')}", note, user["full_name"], now_iso),
                    )
                    updated = conn.execute("SELECT * FROM products WHERE id = ?", (pid,)).fetchone()

                self.send_json(HTTPStatus.OK, {"product": serialize_product(updated)})
                return

            if path == "/api/bills":
                try:
                    bill = create_bill_atomic(conn, user, body)
                except ValueError as e:
                    self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                    return
                self.send_json(HTTPStatus.CREATED, {"bill": sanitize_bill_for_role(bill, user["role"])})
                return

            self.send_error_json(HTTPStatus.NOT_FOUND, "Endpoint not found.")
        finally:
            conn.close()

    # ---------------- API PUT ----------------
    def handle_api_put(self, path: str) -> None:
        conn = get_connection(self.db_path)
        try:
            user = self.authenticate(conn)
            if not user:
                return
            if not self.require_admin(user):
                return

            if path == "/api/store-settings":
                try:
                    body = self.read_json_body()
                    updated_store = update_store_settings(conn, body)
                except ValueError as e:
                    self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                    return
                self.send_json(HTTPStatus.OK, {"store": updated_store})
                return

            m = re.fullmatch(r"/api/products/(\d+)", path)
            if not m:
                self.send_error_json(HTTPStatus.NOT_FOUND, "Endpoint not found.")
                return
            pid = int(m.group(1))

            try:
                body = self.read_json_body()
                data = self._validate_product_payload(body, is_create=False)
            except ValueError as e:
                self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                return

            now_iso = datetime.now().isoformat(timespec="seconds")
            today_str = date.today().isoformat()
            existing = conn.execute("SELECT * FROM products WHERE id = ? AND is_active = 1", (pid,)).fetchone()
            if not existing:
                self.send_error_json(HTTPStatus.NOT_FOUND, "Product not found.")
                return

            try:
                with conn:
                    old_stock = round(float(existing["stock_qty"]), 3)
                    new_stock = data["stock_qty"] if data["stock_qty"] is not None else old_stock
                    conn.execute(
                        """
                        UPDATE products SET
                            barcode = ?, name = ?, category = ?, unit = ?,
                            purchase_price = ?, selling_rate = ?, mrp = ?,
                            gst_percent = ?, supplier = ?, expiry_date = ?,
                            stock_qty = ?, low_stock_threshold = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            data["barcode"], data["name"], data["category"], data["unit"],
                            data["purchase_price"], data["selling_rate"], data["mrp"],
                            data["gst_percent"], data["supplier"], data["expiry_date"],
                            new_stock, data["low_stock_threshold"], now_iso, pid,
                        ),
                    )
                    diff = round(new_stock - old_stock, 3)
                    if abs(diff) > 1e-6:
                        conn.execute(
                            """
                            INSERT INTO stock_movements (
                                product_id, product_name, unit, change_type, qty_change,
                                stock_before, stock_after, movement_date, supplier, reference_no, note, user_name, created_at
                            ) VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, ?, 'EDIT-PRODUCT', 'Stock updated during product edit', ?, ?)
                            """,
                            (pid, data["name"], data["unit"], diff, old_stock, new_stock, today_str, data["supplier"], user["full_name"], now_iso),
                        )
            except sqlite3.IntegrityError:
                self.send_error_json(HTTPStatus.CONFLICT, f"A product with barcode '{data['barcode']}' already exists.")
                return

            updated = conn.execute("SELECT * FROM products WHERE id = ?", (pid,)).fetchone()
            self.send_json(HTTPStatus.OK, {"product": serialize_product(updated)})
        finally:
            conn.close()

    # ---------------- API DELETE ----------------
    def handle_api_delete(self, path: str) -> None:
        conn = get_connection(self.db_path)
        try:
            user = self.authenticate(conn)
            if not user:
                return
            if not self.require_admin(user):
                return

            if path == "/api/store-settings":
                try:
                    body = self.read_json_body()
                    updated_store = update_store_settings(conn, body)
                except ValueError as e:
                    self.send_error_json(HTTPStatus.BAD_REQUEST, str(e))
                    return
                self.send_json(HTTPStatus.OK, {"store": updated_store})
                return

            m = re.fullmatch(r"/api/products/(\d+)", path)
            if not m:
                self.send_error_json(HTTPStatus.NOT_FOUND, "Endpoint not found.")
                return
            pid = int(m.group(1))

            existing = conn.execute("SELECT * FROM products WHERE id = ? AND is_active = 1", (pid,)).fetchone()
            if not existing:
                self.send_error_json(HTTPStatus.NOT_FOUND, "Product not found.")
                return

            has_bills = conn.execute("SELECT 1 FROM bill_items WHERE product_id = ? LIMIT 1", (pid,)).fetchone()
            now_iso = datetime.now().isoformat(timespec="seconds")
            with conn:
                if has_bills:
                    # Preserve historical bill integrity while freeing the barcode
                    archived_barcode = f"{existing['barcode']}__deleted_{pid}"
                    conn.execute(
                        "UPDATE products SET is_active = 0, barcode = ?, updated_at = ? WHERE id = ?",
                        (archived_barcode, now_iso, pid),
                    )
                else:
                    conn.execute("DELETE FROM products WHERE id = ?", (pid,))

            self.send_json(HTTPStatus.OK, {"deleted": True, "id": pid})
        finally:
            conn.close()

    def _validate_product_payload(self, body: Dict[str, Any], is_create: bool) -> Dict[str, Any]:
        barcode = (body.get("barcode") or "").strip()
        name = (body.get("name") or "").strip()
        category = (body.get("category") or "").strip() or "General"
        unit = (body.get("unit") or "").strip().lower()
        supplier = (body.get("supplier") or "").strip() or "General Supplier"
        expiry_date = (body.get("expiry_date") or "").strip() or None

        if not barcode:
            raise ValueError("Barcode / Product Code is required.")
        if not name:
            raise ValueError("Product name is required.")
        if unit not in VALID_UNITS:
            raise ValueError(f"Unit must be one of: {', '.join(VALID_UNITS)}.")

        if expiry_date:
            try:
                date.fromisoformat(expiry_date)
            except ValueError:
                raise ValueError("Expiry date must be in YYYY-MM-DD format.")

        purchase_price = round(parse_float(body.get("purchase_price"), "purchase_price", 0.0), 2)
        selling_rate = round(parse_float(body.get("selling_rate"), "selling_rate", 0.0), 2)
        mrp = round(parse_float(body.get("mrp", selling_rate), "mrp", 0.0), 2)
        gst_percent = round(parse_float(body.get("gst_percent", 0), "gst_percent", 0.0), 2)
        low_stock_threshold = round(parse_float(body.get("low_stock_threshold", 5), "low_stock_threshold", 0.0), 3)

        raw_stock = body.get("stock_qty")
        if is_create:
            stock_qty: Optional[float] = round(parse_float(0 if raw_stock in (None, "") else raw_stock, "stock_qty", 0.0), 3)
        else:
            stock_qty = round(parse_float(raw_stock, "stock_qty", 0.0), 3) if raw_stock not in (None, "") else None

        return {
            "barcode": barcode,
            "name": name,
            "category": category,
            "unit": unit,
            "purchase_price": purchase_price,
            "selling_rate": selling_rate,
            "mrp": mrp,
            "gst_percent": gst_percent,
            "supplier": supplier,
            "expiry_date": expiry_date,
            "stock_qty": stock_qty,
            "low_stock_threshold": low_stock_threshold,
        }


def make_server(host: str = "127.0.0.1", port: int = 8000, db_path: Optional[str] = None) -> ThreadingHTTPServer:
    target_db = db_path or DB_PATH
    init_db(target_db)

    class ConfiguredHandler(GroceryHandler):
        pass

    ConfiguredHandler.db_path = target_db
    return ProductionHTTPServer((host, port), ConfiguredHandler)


def main() -> None:
    port = int(os.environ.get("PORT", "8080"))
    default_host = "0.0.0.0" if ("PORT" in os.environ or "RAILWAY_ENVIRONMENT" in os.environ) else "127.0.0.1"
    host = os.environ.get("HOST", default_host)
    server = make_server(host=host, port=port, db_path=DB_PATH)

    def _shutdown_handler(_signum: int, _frame: Any) -> None:
        raise KeyboardInterrupt

    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown_handler)

    print(f"Grocery Store Management System running at http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
