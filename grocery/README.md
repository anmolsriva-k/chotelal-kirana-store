# Chotelal Kirana Store — Grocery Store Management System

A full-stack Grocery Store Management & POS web application with inventory tracking, atomic billing, QR/barcode scanning, dynamic UPI payment QR generation, role-based access control, and sales analytics.

## Tech Stack
- **Frontend:** Vanilla HTML5, CSS3, JavaScript (`static/index.html`, `static/styles.css`, `static/app.js`) + local `@zxing/library` (`static/vendor/zxing.min.js`)
- **Backend:** Python 3 standard library `http.server` (`ProductionHTTPServer` / `ThreadingHTTPServer`) + `bcrypt` (`server.py`, `config.py`)
- **Database:** SQLite (`db.py`, WAL mode, stored in `data/grocery.db` or `GROCERY_DB_PATH`)

## Environment Variables
Copy `.env.example` to `.env` for local runs, or set these in your hosting dashboard:
- `HOST` (optional; defaults to `127.0.0.1` locally and `0.0.0.0` when `PORT` is set)
- `PORT` (default `8080`, injected automatically by Render/Railway)
- `GROCERY_DB_PATH` (default `data/grocery.db`; set to `/data/grocery.db` when using a persistent volume)
- `SESSION_SECRET` (random 64-char hex string for HMAC-SHA256 session token hashing)
- `SESSION_TTL_HOURS` (default `24`)
- `LOGIN_MAX_ATTEMPTS` (default `5`) & `LOGIN_LOCKOUT_SECONDS` (default `300`)
- `ADMIN_INIT_PASSWORD` & `CASHIER_INIT_PASSWORD` (used only when initializing an empty database)
- `STORE_UPI_ID` (default `chotelalkirana@upi`, editable in the Admin UI under **Accounts**)

## Local Setup & Tests
```bash
python -m venv .venv
# Windows: .venv\Scripts\activate  |  Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
python server.py
```
Run automated tests:
```bash
python -m unittest discover -s tests -v
```
