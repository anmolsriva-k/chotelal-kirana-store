import hashlib
import hmac
import os
import secrets
import sqlite3
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

import bcrypt

from config import load_env_file

load_env_file()

DEFAULT_DB_PATH = os.path.join(os.path.dirname(__file__), "data", "grocery.db")
DB_PATH = os.environ.get("GROCERY_DB_PATH", DEFAULT_DB_PATH)
if not os.path.isabs(DB_PATH):
    DB_PATH = os.path.join(os.path.dirname(__file__), DB_PATH)

STORE_INFO = {
    "name": "Chotelal Kirana Store",
    "address": "Chilbila, Pratapgarh, Uttar Pradesh - 230403",
    "phone": "+91 98450 12345",
    "gstin": "09AABCC1234F1Z5",
    "upi_id": os.environ.get("STORE_UPI_ID", "chotelalkirana@upi"),
}


def get_connection(db_path: Optional[str] = None) -> sqlite3.Connection:
    path = db_path or DB_PATH
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    conn = sqlite3.connect(path, timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 15000;")
    if path != ":memory:":
        conn.execute("PRAGMA journal_mode = WAL;")
    return conn


BCRYPT_PREFIXES = ("$2a$", "$2b$", "$2y$")


def is_bcrypt_hash(stored_hash: str) -> bool:
    return bool(stored_hash) and stored_hash.startswith(BCRYPT_PREFIXES)


def hash_password(password: str) -> str:
    hashed = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=12))
    return hashed.decode("utf-8")


def _verify_legacy_salted_sha256(password: str, stored_hash: str) -> bool:
    try:
        salt, digest = stored_hash.split("$", 1)
    except ValueError:
        return False
    if not salt or not digest:
        return False
    # Support PBKDF2-SHA256 (previous format) as well as raw salted SHA-256 (salt$hex)
    pbkdf2_check = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000).hex()
    if secrets.compare_digest(pbkdf2_check, digest):
        return True
    salted_prefix = hashlib.sha256((salt + password).encode("utf-8")).hexdigest()
    if secrets.compare_digest(salted_prefix, digest):
        return True
    salted_suffix = hashlib.sha256((password + salt).encode("utf-8")).hexdigest()
    return secrets.compare_digest(salted_suffix, digest)


def verify_password(password: str, stored_hash: str) -> bool:
    if not password or not stored_hash:
        return False
    if is_bcrypt_hash(stored_hash):
        try:
            return bcrypt.checkpw(password.encode("utf-8"), stored_hash.encode("utf-8"))
        except ValueError:
            return False
    return _verify_legacy_salted_sha256(password, stored_hash)


def verify_and_migrate_password(conn: sqlite3.Connection, user_row: sqlite3.Row, password: str) -> bool:
    stored_hash = user_row["password_hash"]
    if not verify_password(password, stored_hash):
        return False
    if not is_bcrypt_hash(stored_hash):
        new_hash = hash_password(password)
        with conn:
            conn.execute(
                "UPDATE users SET password_hash = ? WHERE id = ?",
                (new_hash, user_row["id"]),
            )
    return True


def create_user(conn: sqlite3.Connection, username: str, full_name: str, role: str, password: str) -> Dict[str, Any]:
    clean_username = username.strip().lower()
    clean_name = full_name.strip()
    if not clean_name:
        raise ValueError("Full name is required.")
    if not clean_username or len(clean_username) < 3 or len(clean_username) > 32 or not all(c.isalnum() or c in "_.-" for c in clean_username):
        raise ValueError("Username must be 3-32 characters (letters, numbers, _, ., -).")
    if role not in ("admin", "cashier"):
        raise ValueError("Role must be 'admin' or 'cashier'.")
    if not password or len(password) < 8:
        raise ValueError("Password must be at least 8 characters.")
    now_iso = datetime.now().isoformat(timespec="seconds")
    pw_hash = hash_password(password)
    with conn:
        cur = conn.execute(
            "INSERT INTO users (username, full_name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
            (clean_username, clean_name, role, pw_hash, now_iso),
        )
        uid = cur.lastrowid
    return {"id": uid, "username": clean_username, "full_name": clean_name, "role": role}


def change_user_password(conn: sqlite3.Connection, user_id: int, new_password: str) -> None:
    if not new_password or len(new_password) < 8:
        raise ValueError("New password must be at least 8 characters.")
    new_hash = hash_password(new_password)
    with conn:
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (new_hash, user_id))
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))


def init_db(db_path: Optional[str] = None) -> None:
    conn = get_connection(db_path)
    try:
        with conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE,
                    full_name TEXT NOT NULL,
                    role TEXT NOT NULL CHECK (role IN ('admin', 'cashier')),
                    password_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS products (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    barcode TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    category TEXT NOT NULL,
                    unit TEXT NOT NULL CHECK (unit IN ('kg', 'g', 'litre', 'packet', 'piece')),
                    purchase_price REAL NOT NULL CHECK (purchase_price >= 0),
                    selling_rate REAL NOT NULL CHECK (selling_rate >= 0),
                    mrp REAL NOT NULL CHECK (mrp >= 0),
                    gst_percent REAL NOT NULL DEFAULT 0 CHECK (gst_percent >= 0),
                    supplier TEXT NOT NULL,
                    expiry_date TEXT,
                    stock_qty REAL NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
                    low_stock_threshold REAL NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
                    is_active INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS bills (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    bill_no TEXT NOT NULL UNIQUE,
                    created_at TEXT NOT NULL,
                    bill_date TEXT NOT NULL,
                    cashier_id INTEGER NOT NULL,
                    cashier_name TEXT NOT NULL,
                    subtotal REAL NOT NULL,
                    gst_total REAL NOT NULL,
                    discount_amount REAL NOT NULL DEFAULT 0,
                    grand_total REAL NOT NULL,
                    profit_total REAL NOT NULL,
                    payment_method TEXT NOT NULL CHECK (payment_method IN ('Cash', 'UPI', 'Card', 'Credit')),
                    cash_received REAL,
                    change_amount REAL,
                    customer_name TEXT,
                    customer_phone TEXT,
                    payment_ref TEXT,
                    FOREIGN KEY (cashier_id) REFERENCES users(id)
                );

                CREATE TABLE IF NOT EXISTS bill_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    bill_id INTEGER NOT NULL,
                    product_id INTEGER NOT NULL,
                    barcode TEXT NOT NULL,
                    product_name TEXT NOT NULL,
                    unit TEXT NOT NULL,
                    qty REAL NOT NULL,
                    purchase_price REAL NOT NULL,
                    selling_rate REAL NOT NULL,
                    mrp REAL NOT NULL,
                    gst_percent REAL NOT NULL,
                    line_subtotal REAL NOT NULL,
                    line_gst REAL NOT NULL,
                    line_total REAL NOT NULL,
                    line_profit REAL NOT NULL,
                    FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE CASCADE,
                    FOREIGN KEY (product_id) REFERENCES products(id)
                );

                CREATE TABLE IF NOT EXISTS stock_movements (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    product_id INTEGER NOT NULL,
                    product_name TEXT NOT NULL,
                    unit TEXT NOT NULL,
                    change_type TEXT NOT NULL CHECK (change_type IN ('opening', 'stock_in', 'sale', 'adjustment')),
                    qty_change REAL NOT NULL,
                    stock_before REAL NOT NULL,
                    stock_after REAL NOT NULL,
                    movement_date TEXT NOT NULL,
                    supplier TEXT,
                    reference_no TEXT,
                    note TEXT,
                    user_name TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS login_attempts (
                    attempt_key TEXT PRIMARY KEY,
                    fail_count INTEGER NOT NULL DEFAULT 0,
                    first_failed_at TEXT NOT NULL,
                    locked_until TEXT
                );

                CREATE TABLE IF NOT EXISTS store_settings (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    name TEXT NOT NULL,
                    address TEXT NOT NULL,
                    phone TEXT NOT NULL,
                    gstin TEXT NOT NULL,
                    upi_id TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
                CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
                CREATE INDEX IF NOT EXISTS idx_bills_date ON bills(bill_date);
                CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id);
                CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON stock_movements(created_at);
                """
            )
        seed_initial_data(conn)
    finally:
        conn.close()


def seed_initial_data(conn: sqlite3.Connection) -> None:
    now_iso = datetime.now().isoformat(timespec="seconds")
    today = date.today()

    settings_count = conn.execute("SELECT COUNT(*) FROM store_settings").fetchone()[0]
    if settings_count == 0:
        with conn:
            conn.execute(
                """
                INSERT INTO store_settings (id, name, address, phone, gstin, upi_id, updated_at)
                VALUES (1, ?, ?, ?, ?, ?, ?)
                """,
                (
                    STORE_INFO["name"],
                    STORE_INFO["address"],
                    STORE_INFO["phone"],
                    STORE_INFO["gstin"],
                    STORE_INFO["upi_id"],
                    now_iso,
                ),
            )

    user_count = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]

    if user_count == 0:
        admin_pw = os.environ.get("ADMIN_INIT_PASSWORD", "").strip()
        cashier_pw = os.environ.get("CASHIER_INIT_PASSWORD", "").strip()
        if not admin_pw or not cashier_pw:
            raise RuntimeError(
                "ADMIN_INIT_PASSWORD and CASHIER_INIT_PASSWORD must be set in .env or environment before first run."
            )
        users = [
            ("admin", "Rajesh Sharma (Owner)", "admin", hash_password(admin_pw), now_iso),
            ("cashier", "Priya Nair (Cashier)", "cashier", hash_password(cashier_pw), now_iso),
        ]
        with conn:
            conn.executemany(
                "INSERT INTO users (username, full_name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
                users,
            )

    product_count = conn.execute("SELECT COUNT(*) FROM products").fetchone()[0]
    if product_count > 0:
        return

    def exp(days: Optional[int]) -> Optional[str]:
        if days is None:
            return None
        return (today + timedelta(days=days)).isoformat()

    # 20 common Indian grocery items with realistic rates, GST, suppliers, expiry dates & stock states
    sample_products: List[Tuple[Any, ...]] = [
        ("890100100101", "India Gate Basmati Rice", "Staples & Grains", "kg", 98.0, 120.0, 135.0, 5.0, "Shree Balaji Agro", exp(240), 45.0, 10.0),
        ("890100100102", "Toor Dal (Arhar)", "Staples & Grains", "kg", 132.0, 158.0, 175.0, 0.0, "Shree Balaji Agro", exp(180), 32.5, 8.0),
        ("890100100103", "Aashirvaad Whole Wheat Atta", "Staples & Grains", "kg", 42.0, 52.0, 58.0, 0.0, "ITC Distributors", exp(120), 60.0, 15.0),
        ("890100100104", "Fortune Sunflower Oil", "Oils & Ghee", "litre", 128.0, 152.0, 170.0, 5.0, "Adani Wilmar Agency", exp(210), 28.0, 8.0),
        ("890100100105", "Amul Pure Cow Ghee", "Oils & Ghee", "litre", 540.0, 620.0, 660.0, 12.0, "Amul Dairy Depot", exp(150), 9.0, 5.0),
        ("890100100106", "Amul Taaza Toned Milk", "Dairy & Eggs", "litre", 50.0, 56.0, 58.0, 0.0, "Amul Dairy Depot", exp(3), 18.0, 10.0),
        ("890100100107", "Amul Pasteurised Butter", "Dairy & Eggs", "packet", 48.0, 56.0, 60.0, 12.0, "Amul Dairy Depot", exp(14), 4.0, 6.0),
        ("890100100108", "Tata Salt (Iodised)", "Spices & Masalas", "packet", 21.0, 26.0, 28.0, 0.0, "Tata Consumer Supply", exp(365), 40.0, 10.0),
        ("890100100109", "Madhur Pure Sugar", "Staples & Grains", "kg", 41.0, 48.0, 54.0, 5.0, "Shree Balaji Agro", exp(300), 35.0, 10.0),
        ("890100100110", "Tata Tea Gold (250g)", "Snacks & Beverages", "packet", 122.0, 145.0, 160.0, 5.0, "Tata Consumer Supply", exp(220), 22.0, 6.0),
        ("890100100111", "Parle-G Gold Biscuits", "Snacks & Beverages", "packet", 8.0, 10.0, 10.0, 18.0, "Parle Wholesale", exp(90), 55.0, 15.0),
        ("890100100112", "Maggi 2-Minute Noodles", "Snacks & Beverages", "packet", 11.5, 14.0, 14.0, 18.0, "Nestle Distributors", exp(20), 6.0, 12.0),
        ("890100100113", "Everest Turmeric Powder", "Spices & Masalas", "packet", 28.0, 35.0, 38.0, 5.0, "Everest Spice House", exp(260), 24.0, 6.0),
        ("890100100114", "Everest Kashmiri Red Chilli", "Spices & Masalas", "packet", 44.0, 55.0, 60.0, 5.0, "Everest Spice House", exp(250), 0.0, 5.0),
        ("890100100115", "Jeera (Cumin Seeds)", "Spices & Masalas", "g", 0.48, 0.65, 0.75, 5.0, "Everest Spice House", exp(200), 1500.0, 400.0),
        ("890100100116", "Thick Poha (Flattened Rice)", "Staples & Grains", "kg", 48.0, 62.0, 70.0, 0.0, "Shree Balaji Agro", exp(160), 19.0, 5.0),
        ("890100100117", "Rajdhani Besan (Gram Flour)", "Staples & Grains", "kg", 76.0, 95.0, 110.0, 0.0, "Shree Balaji Agro", exp(130), 16.0, 5.0),
        ("890100100118", "Fresh Farm Tomatoes", "Vegetables & Fruits", "kg", 24.0, 36.0, 45.0, 0.0, "KR Market Fresh", exp(4), 14.5, 6.0),
        ("890100100119", "Red Onions (Nashik)", "Vegetables & Fruits", "kg", 30.0, 42.0, 50.0, 0.0, "KR Market Fresh", exp(25), 38.0, 10.0),
        ("890100100120", "Surf Excel Quick Wash Bar", "Personal & Home Care", "piece", 18.0, 22.0, 25.0, 18.0, "HUL Agency", exp(540), 3.0, 8.0),
    ]

    with conn:
        for row in sample_products:
            barcode, name, category, unit, p_price, s_rate, mrp, gst, supplier, expiry_date, stock_qty, threshold = row
            cur = conn.execute(
                """
                INSERT INTO products (
                    barcode, name, category, unit, purchase_price, selling_rate, mrp,
                    gst_percent, supplier, expiry_date, stock_qty, low_stock_threshold,
                    is_active, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                """,
                (
                    barcode, name, category, unit, p_price, s_rate, mrp,
                    gst, supplier, expiry_date, stock_qty, threshold,
                    now_iso, now_iso,
                ),
            )
            pid = cur.lastrowid
            conn.execute(
                """
                INSERT INTO stock_movements (
                    product_id, product_name, unit, change_type, qty_change,
                    stock_before, stock_after, movement_date, supplier, reference_no, note, user_name, created_at
                ) VALUES (?, ?, ?, 'opening', ?, 0, ?, ?, ?, 'OPENING', 'Initial store stock', 'Rajesh Sharma (Owner)', ?)
                """,
                (pid, name, unit, stock_qty, stock_qty, today.isoformat(), supplier, now_iso),
            )

        # Seed a few historical bills (earlier this month + today) so Dashboard and Reports show live metrics immediately
        admin_row = conn.execute("SELECT id, full_name FROM users WHERE role='admin' LIMIT 1").fetchone()
        cashier_row = conn.execute("SELECT id, full_name FROM users WHERE role='cashier' LIMIT 1").fetchone()

        def create_seeded_bill(bill_date: date, seq: int, user_row: sqlite3.Row, payment_method: str, items_spec: List[Tuple[str, float]], discount: float = 0.0, customer_name: Optional[str] = None) -> None:
            bill_no = f"INV-{bill_date.strftime('%Y%m%d')}-{seq:04d}"
            ts = f"{bill_date.isoformat()}T11:{15 + seq:02d}:00"
            subtotal = 0.0
            gst_total = 0.0
            profit_total = 0.0
            prepared_items = []
            for barcode, qty in items_spec:
                p = conn.execute("SELECT * FROM products WHERE barcode = ?", (barcode,)).fetchone()
                line_sub = round(p["selling_rate"] * qty, 2)
                line_gst = round(line_sub * (p["gst_percent"] / 100.0), 2)
                line_tot = round(line_sub + line_gst, 2)
                line_prof = round((p["selling_rate"] - p["purchase_price"]) * qty, 2)
                subtotal += line_sub
                gst_total += line_gst
                profit_total += line_prof
                prepared_items.append((p, qty, line_sub, line_gst, line_tot, line_prof))

            subtotal = round(subtotal, 2)
            gst_total = round(gst_total, 2)
            grand_total = round(max(0.0, subtotal + gst_total - discount), 2)
            profit_total = round(profit_total - discount, 2)
            cash_rec = grand_total if payment_method == "Cash" else None
            change_amt = 0.0 if payment_method == "Cash" else None

            bcur = conn.execute(
                """
                INSERT INTO bills (
                    bill_no, created_at, bill_date, cashier_id, cashier_name,
                    subtotal, gst_total, discount_amount, grand_total, profit_total,
                    payment_method, cash_received, change_amount, customer_name, customer_phone, payment_ref
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    bill_no, ts, bill_date.isoformat(), user_row["id"], user_row["full_name"],
                    subtotal, gst_total, discount, grand_total, profit_total,
                    payment_method, cash_rec, change_amt, customer_name, None, None,
                ),
            )
            bill_id = bcur.lastrowid
            for p, qty, line_sub, line_gst, line_tot, line_prof in prepared_items:
                conn.execute(
                    """
                    INSERT INTO bill_items (
                        bill_id, product_id, barcode, product_name, unit, qty,
                        purchase_price, selling_rate, mrp, gst_percent,
                        line_subtotal, line_gst, line_total, line_profit
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        bill_id, p["id"], p["barcode"], p["name"], p["unit"], qty,
                        p["purchase_price"], p["selling_rate"], p["mrp"], p["gst_percent"],
                        line_sub, line_gst, line_tot, line_prof,
                    ),
                )

        yesterday = today - timedelta(days=1)
        earlier_month = today.replace(day=1) if today.day > 2 else today - timedelta(days=2)

        create_seeded_bill(
            earlier_month, 1, admin_row, "UPI",
            [("890100100101", 2.0), ("890100100102", 1.5), ("890100100104", 2.0)],
            discount=10.0,
        )
        create_seeded_bill(
            yesterday, 1, cashier_row, "Cash",
            [("890100100103", 5.0), ("890100100108", 2.0), ("890100100110", 1.0), ("890100100111", 4.0)],
        )
        create_seeded_bill(
            today, 1, cashier_row, "UPI",
            [("890100100106", 2.0), ("890100100118", 1.5), ("890100100119", 2.0)],
        )
        create_seeded_bill(
            today, 2, cashier_row, "Cash",
            [("890100100101", 1.5), ("890100100105", 0.5), ("890100100113", 2.0)],
            discount=5.0,
        )


def _rate_limit_keys(client_ip: str, username: str) -> Tuple[str, str]:
    ip = (client_ip or "unknown").strip()
    user = (username or "").strip().lower()
    return f"ip_user:{ip}:{user}", f"ip:{ip}"


def check_login_rate_limit(conn: sqlite3.Connection, client_ip: str, username: str) -> Optional[int]:
    now = datetime.now()
    keys = _rate_limit_keys(client_ip, username)
    max_retry: Optional[int] = None
    for key in keys:
        row = conn.execute("SELECT locked_until FROM login_attempts WHERE attempt_key = ?", (key,)).fetchone()
        if row and row["locked_until"]:
            try:
                locked_dt = datetime.fromisoformat(row["locked_until"])
            except ValueError:
                continue
            if locked_dt > now:
                remaining = int((locked_dt - now).total_seconds()) + 1
                max_retry = max(max_retry or 0, remaining)
            else:
                with conn:
                    conn.execute("DELETE FROM login_attempts WHERE attempt_key = ?", (key,))
    return max_retry


def record_failed_login(
    conn: sqlite3.Connection,
    client_ip: str,
    username: str,
    max_attempts: Optional[int] = None,
    lockout_seconds: Optional[int] = None,
) -> Optional[int]:
    limit = max_attempts if max_attempts is not None else int(os.environ.get("LOGIN_MAX_ATTEMPTS", "5"))
    cooldown = lockout_seconds if lockout_seconds is not None else int(os.environ.get("LOGIN_LOCKOUT_SECONDS", "300"))
    now = datetime.now()
    now_iso = now.isoformat(timespec="seconds")
    window_start = now - timedelta(seconds=cooldown)

    ip_user_key, ip_key = _rate_limit_keys(client_ip, username)
    thresholds = [(ip_user_key, limit), (ip_key, max(limit * 2, 10))]
    locked_for: Optional[int] = None

    with conn:
        for key, key_limit in thresholds:
            row = conn.execute(
                "SELECT fail_count, first_failed_at, locked_until FROM login_attempts WHERE attempt_key = ?",
                (key,),
            ).fetchone()
            if not row:
                count = 1
                first_iso = now_iso
            else:
                try:
                    first_dt = datetime.fromisoformat(row["first_failed_at"])
                except ValueError:
                    first_dt = now
                if first_dt < window_start:
                    count = 1
                    first_iso = now_iso
                else:
                    count = int(row["fail_count"]) + 1
                    first_iso = row["first_failed_at"]

            locked_until = None
            if count >= key_limit:
                locked_until = (now + timedelta(seconds=cooldown)).isoformat(timespec="seconds")
                locked_for = cooldown

            conn.execute(
                """
                INSERT INTO login_attempts (attempt_key, fail_count, first_failed_at, locked_until)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(attempt_key) DO UPDATE SET
                    fail_count = excluded.fail_count,
                    first_failed_at = excluded.first_failed_at,
                    locked_until = excluded.locked_until
                """,
                (key, count, first_iso, locked_until),
            )
    return locked_for


def clear_login_failures(conn: sqlite3.Connection, client_ip: str, username: str) -> None:
    ip_user_key, _ = _rate_limit_keys(client_ip, username)
    with conn:
        conn.execute("DELETE FROM login_attempts WHERE attempt_key = ?", (ip_user_key,))


_EPHEMERAL_SESSION_SECRET = secrets.token_hex(32)


def _get_session_secret() -> bytes:
    secret = os.environ.get("SESSION_SECRET", "").strip() or _EPHEMERAL_SESSION_SECRET
    return secret.encode("utf-8")


def _hash_session_token(raw_token: str) -> str:
    return hmac.new(_get_session_secret(), raw_token.encode("utf-8"), hashlib.sha256).hexdigest()


def create_session(conn: sqlite3.Connection, user_id: int, ttl_hours: Optional[int] = None) -> str:
    raw_token = secrets.token_urlsafe(32)
    token_digest = _hash_session_token(raw_token)
    hours = ttl_hours if ttl_hours is not None else int(os.environ.get("SESSION_TTL_HOURS", "24"))
    now = datetime.now()
    now_iso = now.isoformat(timespec="seconds")
    expires = now + timedelta(hours=hours)
    with conn:
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now_iso,))
        conn.execute(
            "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
            (token_digest, user_id, now_iso, expires.isoformat(timespec="seconds")),
        )
    return raw_token


def get_user_by_token(conn: sqlite3.Connection, token: str) -> Optional[Dict[str, Any]]:
    if not token:
        return None
    token_digest = _hash_session_token(token)
    row = conn.execute(
        """
        SELECT u.id, u.username, u.full_name, u.role, s.expires_at
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token = ?
        """,
        (token_digest,),
    ).fetchone()
    if not row:
        return None
    now_iso = datetime.now().isoformat(timespec="seconds")
    if row["expires_at"] <= now_iso:
        with conn:
            conn.execute("DELETE FROM sessions WHERE token = ?", (token_digest,))
        return None
    return {
        "id": row["id"],
        "username": row["username"],
        "full_name": row["full_name"],
        "role": row["role"],
    }


def invalidate_session(conn: sqlite3.Connection, token: str) -> None:
    if not token:
        return
    token_digest = _hash_session_token(token)
    with conn:
        conn.execute("DELETE FROM sessions WHERE token = ?", (token_digest,))


def serialize_product(row: sqlite3.Row, today_date: Optional[date] = None, role: str = "admin") -> Dict[str, Any]:
    today_d = today_date or date.today()
    stock_qty = round(float(row["stock_qty"]), 3)
    threshold = float(row["low_stock_threshold"])
    expiry = row["expiry_date"]
    expiry_status = "ok"
    days_to_expiry: Optional[int] = None
    if expiry:
        try:
            exp_d = date.fromisoformat(expiry)
            days_to_expiry = (exp_d - today_d).days
            if days_to_expiry < 0:
                expiry_status = "expired"
            elif days_to_expiry <= 30:
                expiry_status = "expiring_soon"
        except ValueError:
            pass

    if stock_qty <= 0:
        stock_status = "out_of_stock"
    elif stock_qty <= threshold:
        stock_status = "low_stock"
    else:
        stock_status = "in_stock"

    result: Dict[str, Any] = {
        "id": row["id"],
        "barcode": row["barcode"],
        "name": row["name"],
        "category": row["category"],
        "unit": row["unit"],
        "selling_rate": float(row["selling_rate"]),
        "mrp": float(row["mrp"]),
        "gst_percent": float(row["gst_percent"]),
        "supplier": row["supplier"],
        "expiry_date": expiry,
        "stock_qty": stock_qty,
        "low_stock_threshold": threshold,
        "stock_status": stock_status,
        "expiry_status": expiry_status,
        "days_to_expiry": days_to_expiry,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if role == "admin":
        result["purchase_price"] = float(row["purchase_price"])
    return result


def sanitize_bill_for_role(bill: Dict[str, Any], role: str) -> Dict[str, Any]:
    if role == "admin":
        return bill
    cleaned = dict(bill)
    cleaned.pop("profit_total", None)
    cleaned.pop("customer_name", None)
    cleaned.pop("customer_phone", None)
    if "items" in cleaned and isinstance(cleaned["items"], list):
        sanitized_items = []
        for item in cleaned["items"]:
            it = dict(item)
            it.pop("line_profit", None)
            it.pop("purchase_price", None)
            sanitized_items.append(it)
        cleaned["items"] = sanitized_items
    return cleaned


def create_bill_atomic(
    conn: sqlite3.Connection,
    user: Dict[str, Any],
    payload: Dict[str, Any],
) -> Dict[str, Any]:
    items = payload.get("items") or []
    if not isinstance(items, list) or len(items) == 0:
        raise ValueError("Bill must contain at least one item.")

    payment_method = payload.get("payment_method", "Cash")
    if payment_method not in ("Cash", "UPI", "Card", "Credit"):
        raise ValueError("Invalid payment method. Choose Cash, UPI, Card, or Credit.")

    discount_amount = round(float(payload.get("discount_amount") or 0.0), 2)
    if discount_amount < 0:
        raise ValueError("Discount cannot be negative.")

    customer_name = (payload.get("customer_name") or "").strip() or None
    customer_phone = (payload.get("customer_phone") or "").strip() or None
    payment_ref = (payload.get("payment_ref") or "").strip() or None
    if payment_method == "Credit" and not customer_name:
        raise ValueError("Customer name is required for Credit (udhaar) bills.")

    now = datetime.now()
    today_str = now.date().isoformat()
    now_iso = now.isoformat(timespec="seconds")

    # Aggregate quantities by product_id in case the same product appears twice in payload
    merged_qty: Dict[int, float] = {}
    ordered_pids: List[int] = []
    for item in items:
        try:
            pid = int(item["product_id"])
            qty = round(float(item["qty"]), 3)
        except (KeyError, TypeError, ValueError):
            raise ValueError("Each item must have a valid product_id and numeric qty.")
        if qty <= 0:
            raise ValueError("Quantity must be greater than zero.")
        if pid not in merged_qty:
            merged_qty[pid] = 0.0
            ordered_pids.append(pid)
        merged_qty[pid] = round(merged_qty[pid] + qty, 3)

    conn.isolation_level = None
    conn.execute("BEGIN IMMEDIATE")
    try:
        subtotal = 0.0
        gst_total = 0.0
        profit_total = 0.0
        prepared: List[Dict[str, Any]] = []

        for pid in ordered_pids:
            qty = merged_qty[pid]
            p = conn.execute(
                "SELECT * FROM products WHERE id = ? AND is_active = 1", (pid,)
            ).fetchone()
            if not p:
                raise ValueError(f"Product ID {pid} not found or inactive.")

            avail = round(float(p["stock_qty"]), 3)
            if qty > avail + 1e-9:
                raise ValueError(
                    f"Insufficient stock for {p['name']}: requested {qty} {p['unit']}, available {avail} {p['unit']}."
                )

            line_sub = round(float(p["selling_rate"]) * qty, 2)
            line_gst = round(line_sub * (float(p["gst_percent"]) / 100.0), 2)
            line_total = round(line_sub + line_gst, 2)
            line_profit = round((float(p["selling_rate"]) - float(p["purchase_price"])) * qty, 2)

            subtotal += line_sub
            gst_total += line_gst
            profit_total += line_profit

            prepared.append(
                {
                    "product": p,
                    "qty": qty,
                    "avail": avail,
                    "new_stock": round(max(0.0, avail - qty), 3),
                    "line_sub": line_sub,
                    "line_gst": line_gst,
                    "line_total": line_total,
                    "line_profit": line_profit,
                }
            )

        subtotal = round(subtotal, 2)
        gst_total = round(gst_total, 2)
        gross_total = round(subtotal + gst_total, 2)
        if discount_amount > gross_total:
            raise ValueError(f"Discount (₹{discount_amount:.2f}) cannot exceed total (₹{gross_total:.2f}).")

        grand_total = round(gross_total - discount_amount, 2)
        profit_total = round(profit_total - discount_amount, 2)

        cash_received: Optional[float] = None
        change_amount: Optional[float] = None
        if payment_method == "Cash":
            raw_cash = payload.get("cash_received")
            cash_received = round(float(raw_cash), 2) if raw_cash not in (None, "") else grand_total
            if cash_received + 1e-9 < grand_total:
                raise ValueError(
                    f"Cash received (₹{cash_received:.2f}) is less than grand total (₹{grand_total:.2f})."
                )
            change_amount = round(max(0.0, cash_received - grand_total), 2)

        # Generate unique sequential bill number for the day
        prefix = f"INV-{now.strftime('%Y%m%d')}-"
        last_bill = conn.execute(
            "SELECT bill_no FROM bills WHERE bill_no LIKE ? ORDER BY id DESC LIMIT 1",
            (prefix + "%",),
        ).fetchone()
        next_seq = 1
        if last_bill:
            try:
                next_seq = int(last_bill["bill_no"].split("-")[-1]) + 1
            except ValueError:
                next_seq = 1
        bill_no = f"{prefix}{next_seq:04d}"

        bcur = conn.execute(
            """
            INSERT INTO bills (
                bill_no, created_at, bill_date, cashier_id, cashier_name,
                subtotal, gst_total, discount_amount, grand_total, profit_total,
                payment_method, cash_received, change_amount, customer_name, customer_phone, payment_ref
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                bill_no, now_iso, today_str, user["id"], user["full_name"],
                subtotal, gst_total, discount_amount, grand_total, profit_total,
                payment_method, cash_received, change_amount, customer_name, customer_phone, payment_ref,
            ),
        )
        bill_id = bcur.lastrowid

        for entry in prepared:
            p = entry["product"]
            qty = entry["qty"]
            conn.execute(
                """
                INSERT INTO bill_items (
                    bill_id, product_id, barcode, product_name, unit, qty,
                    purchase_price, selling_rate, mrp, gst_percent,
                    line_subtotal, line_gst, line_total, line_profit
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    bill_id, p["id"], p["barcode"], p["name"], p["unit"], qty,
                    p["purchase_price"], p["selling_rate"], p["mrp"], p["gst_percent"],
                    entry["line_sub"], entry["line_gst"], entry["line_total"], entry["line_profit"],
                ),
            )
            conn.execute(
                "UPDATE products SET stock_qty = ?, updated_at = ? WHERE id = ?",
                (entry["new_stock"], now_iso, p["id"]),
            )
            conn.execute(
                """
                INSERT INTO stock_movements (
                    product_id, product_name, unit, change_type, qty_change,
                    stock_before, stock_after, movement_date, supplier, reference_no, note, user_name, created_at
                ) VALUES (?, ?, ?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    p["id"], p["name"], p["unit"], -qty,
                    entry["avail"], entry["new_stock"], today_str,
                    None, bill_no, f"Sold on bill {bill_no}", user["full_name"], now_iso,
                ),
            )

        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise

    return get_bill_detail(conn, bill_id)


def get_store_settings(conn: sqlite3.Connection) -> Dict[str, Any]:
    row = conn.execute("SELECT name, address, phone, gstin, upi_id FROM store_settings WHERE id = 1").fetchone()
    if not row:
        return dict(STORE_INFO)
    return dict(row)


def update_store_settings(conn: sqlite3.Connection, payload: Dict[str, Any]) -> Dict[str, Any]:
    current = get_store_settings(conn)
    name = (payload.get("name") if payload.get("name") is not None else current["name"]).strip()
    address = (payload.get("address") if payload.get("address") is not None else current["address"]).strip()
    phone = (payload.get("phone") if payload.get("phone") is not None else current["phone"]).strip()
    gstin = (payload.get("gstin") if payload.get("gstin") is not None else current["gstin"]).strip()
    upi_id = (payload.get("upi_id") if payload.get("upi_id") is not None else current["upi_id"]).strip()

    if not name:
        raise ValueError("Store name is required.")
    if not upi_id or "@" not in upi_id or " " in upi_id or len(upi_id) < 5:
        raise ValueError("Valid UPI ID is required (e.g. chotelal@okicici or 9845012345@ybl).")

    now_iso = datetime.now().isoformat(timespec="seconds")
    with conn:
        conn.execute(
            """
            INSERT INTO store_settings (id, name, address, phone, gstin, upi_id, updated_at)
            VALUES (1, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                address = excluded.address,
                phone = excluded.phone,
                gstin = excluded.gstin,
                upi_id = excluded.upi_id,
                updated_at = excluded.updated_at
            """,
            (name, address, phone, gstin, upi_id, now_iso),
        )
    return get_store_settings(conn)


def get_bill_detail(conn: sqlite3.Connection, bill_id: int) -> Dict[str, Any]:
    bill_row = conn.execute("SELECT * FROM bills WHERE id = ?", (bill_id,)).fetchone()
    if not bill_row:
        raise ValueError("Bill not found.")
    item_rows = conn.execute("SELECT * FROM bill_items WHERE bill_id = ? ORDER BY id ASC", (bill_id,)).fetchall()
    bill_dict = dict(bill_row)
    bill_dict["items"] = [dict(r) for r in item_rows]
    bill_dict["store"] = get_store_settings(conn)
    return bill_dict
