import argparse
import logging
import os
import sys
import tomllib

from dotenv import load_dotenv

from .api import ApiError, FunPay, Playerok
from .bot import Bot, load_products, telegram
from .db import DB
from .skins import Lis, Skins, load_skins


def clients(db, live=False):
    found = []
    if key := os.getenv("FUNPAY_GOLDEN_KEY"):
        found.append(FunPay(key, os.getenv("FUNPAY_USER_AGENT", ""), live=live,
                            load=lambda: db.get("funpay_cookies"),
                            save=lambda value: db.set("funpay_cookies", value)))
    if key := os.getenv("PLAYEROK_API_KEY"):
        found.append(Playerok(key, live=live))
    if not found:
        sys.exit("В .env нет ни FUNPAY_GOLDEN_KEY, ни PLAYEROK_API_KEY")
    return found


def main(argv=None):
    parser = argparse.ArgumentParser(prog="store", description="Магазин на FunPay и Playerok")
    parser.add_argument("--config", default="shop.toml")
    parser.add_argument("--db", default="shop.db")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check", help="проверить ключи, ничего не меняя")
    run = commands.add_parser("run", help="запустить (без --live ничего не отправляет)")
    run.add_argument("--live", action="store_true", help="выдавать товары по-настоящему")
    commands.add_parser("stock", help="остатки")
    add = commands.add_parser("add", help="пополнить склад из файла, одна строка = один товар")
    add.add_argument("product")
    add.add_argument("file")
    commands.add_parser("skins", help="какие скины бот выставит и почём (ключи не нужны)")
    commands.add_parser("orders", help="последние заказы")
    done = commands.add_parser("done", help="заказ выдан вручную, бот его не тронет")
    done.add_argument("order", help="например funpay:ENHZGW8Q")
    args = parser.parse_args(argv)

    load_dotenv(".env")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        with open(args.config, "rb") as f:
            config = tomllib.load(f)
        products = load_products(config)
        rules = load_skins(config)
    except (OSError, ValueError) as e:
        sys.exit(f"{e}\nОбразец настроек: store/shop.example.toml")
    db = DB(args.db, scratch=args.command == "run" and not args.live)

    live = args.command == "run" and args.live
    lis = Lis(os.getenv("LIS_SKINS_API_KEY", ""), live=live) if rules else None

    if args.command == "check":
        failed = False
        for client in clients(db) + ([lis] if lis else []):
            try:
                print(f"{client.name}: OK, {client.describe()}")
            except ApiError as e:
                failed = True
                print(f"{client.name}: ОШИБКА, {e}")
        sys.exit(failed)
    elif args.command == "skins":
        if not rules:
            sys.exit(f"В {args.config} нет раздела [skins]")
        try:
            for name, (cost, price) in Skins(db, lis, rules, print).plan().items():
                print(f"{name}: закупка ${cost:.2f}, цена {price} ₽, "
                      f"прибыль {rules['net'](price) - cost * rules['usd_rub']:.0f} ₽")
        except ApiError as e:
            sys.exit(str(e))
    elif args.command == "stock":
        for p in products:
            if p["mode"] == "stock":
                print(f"{p['id']}: {db.left(p['id'])}")
    elif args.command == "add":
        if args.product not in [p["id"] for p in products if p["mode"] == "stock"]:
            sys.exit(f"В {args.config} нет товара {args.product} с mode = \"stock\"")
        with open(args.file, encoding="utf-8-sig") as f:
            lines = [line.strip() for line in f if line.strip()]
        added = db.add_stock(args.product, lines)
        print(f"Добавлено {added}, повторов пропущено {len(lines) - added}, "
              f"всего на складе {db.left(args.product)}")
    elif args.command == "orders":
        for r in db.con.execute("SELECT * FROM orders ORDER BY created DESC LIMIT 30"):
            print(f"{r['key']}  {r['state']}  {r['title']}")
    elif args.command == "done":
        row = db.order(args.order)
        if not row:
            sys.exit("Такого заказа нет")
        db.update(args.order, state="done")
        if not row["attempts"]:
            db.release(args.order)
        print("Готово")
    else:
        if not args.live:
            print("Пробный режим: ничего не отправляю. Для настоящей выдачи: run --live")
        settings = config.get("settings", {})
        notify = telegram(os.getenv("TELEGRAM_BOT_TOKEN"), os.getenv("TELEGRAM_CHAT_ID"))
        prefix = "" if args.live else "[ПРОБА] "
        tell = lambda text: notify(prefix + text)
        shops = clients(db, args.live)
        if rules and not (lis.api_key and any(c.name == "playerok" for c in shops)):
            sys.exit("Для скинов нужны LIS_SKINS_API_KEY и PLAYEROK_API_KEY в .env")
        try:
            Bot(db, shops, products, tell, skins=Skins(db, lis, rules, tell) if rules else None,
                interval=settings.get("interval", 15),
                low_stock=settings.get("low_stock", 3)).run()
        except KeyboardInterrupt:
            print("Остановлен")


if __name__ == "__main__":
    main()
