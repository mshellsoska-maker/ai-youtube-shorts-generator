"""Print signed initData so the Mini App can be opened in a normal browser during development.

uv run python -m app.tools.dev_init_data --user-id 123456789
"""

import argparse

from app.config import get_settings
from app.security import build_init_data


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--user-id", type=int, required=True)
    parser.add_argument("--first-name", default="Dev")
    parser.add_argument("--username")
    parser.add_argument("--start-param")
    args = parser.parse_args()
    print(build_init_data(get_settings().bot_token, args.user_id, args.first_name, args.username, args.start_param))


if __name__ == "__main__":
    main()
