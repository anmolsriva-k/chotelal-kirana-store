import os
from typing import Optional

BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def load_env_file(env_path: Optional[str] = None) -> None:
    path = env_path or os.path.join(BASE_DIR, ".env")
    if not os.path.isfile(path):
        return
    with open(path, "r", encoding="utf-8") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip()
            if len(value) >= 2 and ((value[0] == value[-1] == '"') or (value[0] == value[-1] == "'")):
                value = value[1:-1]
            if key and key not in os.environ:
                os.environ[key] = value
