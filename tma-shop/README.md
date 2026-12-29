# TMA Shop

Telegram Mini App для продажи цифровых услуг: eSIM, зарубежные подписки, пополнение игр и подарочные карты, номера для SMS.
Backend и бот на Python (FastAPI, aiogram 3), Mini App на React.

- [Прочитайте до запуска: правила Telegram](#правила-telegram)
- [Структура](#структура)
- [Локальный запуск](#локальный-запуск)
- [Деплой на VPS](#деплой-на-vps)
- [Админ-панель](#админ-панель)
- [Как подключить реального поставщика](#как-подключить-реального-поставщика)
- [Как добавить способ оплаты](#как-добавить-способ-оплаты)
- [Как устроена надёжность](#как-устроена-надёжность)
- [Что осталось сделать до продаж](#что-осталось-сделать-до-продаж)

## Правила Telegram

**Цифровые товары внутри Telegram можно продавать только за Stars.** Это прямо сказано в
[документации](https://core.telegram.org/bots/payments-stars): криптовалюта и другие платёжные системы для цифровых
товаров в ботах и Mini Apps запрещены. За нарушение бота могут заблокировать вместе с аудиторией.

Код поддерживает и Stars, и Crypto Pay, но крипта выключена, пока вы не зададите `CRYPTO_PAY_TOKEN`. Включать её, СБП или
TON Connect внутри Mini App — ваш осознанный риск. Более безопасный путь: в Telegram принимать Stars, а другие способы
вынести на отдельный сайт.

Telegram также требует, чтобы бот отвечал на `/paysupport` и `/terms`. Команды готовы, заполните `SUPPORT_CONTACT` и `TERMS_URL`.

Перепродажа готовых аккаунтов и оплата чужих подписок часто нарушают условия самих сервисов (OpenAI, Spotify, Adobe).
Проверьте их и заложите возвраты в экономику.

## Структура

```
tma-shop/
├── docker-compose.yml        PostgreSQL, Redis, backend, web
├── .env.example              все настройки с пояснениями
├── deploy/nginx.conf         reverse proxy для VPS
├── backend/
│   ├── alembic/              миграции
│   ├── app/
│   │   ├── main.py           сборка FastAPI, запуск бота и воркера
│   │   ├── context.py        создание и связывание всех сервисов
│   │   ├── models.py         таблицы
│   │   ├── security.py       проверка initData (HMAC-SHA256)
│   │   ├── kv.py             Redis или память: кэш, блокировки, лимиты
│   │   ├── worker.py         фоновый опрос поставщиков и счетов
│   │   ├── api/              REST: витрина, админка, вебхуки
│   │   ├── bot/              команды, Stars, админ-чат
│   │   ├── payments/         PaymentGateway: stars, crypto, balance, sbp, ton_connect
│   │   ├── fulfillment/      FulfillmentProvider: mock, stock
│   │   └── services/         заказы, каталог, курсы, статистика, уведомления
│   └── tests/
└── frontend/
    ├── preview/              кликабельный макет без сервера и снимки всех экранов
    └── src/
        ├── lib/              SDK Telegram, клиент API, форматирование
        ├── goods/            товары-предметы: SIM-карта, иконка, карта, SMS; логотипы и флаги
        ├── season/           снег, гирлянда и даты новогоднего оформления
        ├── components/       интерфейс и экран оплаты
        └── pages/            магазин, товар, заказ, профиль, админка
```

### Оформление

Магазин всегда чёрный и не подстраивается под тему Telegram: цвет дают только товары.

- **Вид товара** выбирается по категории: eSIM рисуется SIM-картой с флагом (по эмодзи в `icon`), подарочная карта
  пластиковой картой, номер сообщением, остальное иконкой приложения. Картинки загружать не нужно.
- **Главная** состоит из категорий: на плитке стоят первые три товара категории, отдельная картинка не нужна.
- **Бренд** ищется по адресу товара (`spotify`, `netflix-premium`) в `src/goods/brands.ts`. Если бренда там нет, товар
  получит свой цвет из каталога и первую букву названия.
- **Новогоднее оформление** включается само с 1 декабря по 14 января, даты заданы в `src/season/season.ts`. Покупатель
  может выключить его в профиле. При системной настройке «уменьшить движение» снег не идёт.

**Макет для правок.** `npm run build:preview && node preview/shots.mjs` собирает в `frontend/preview-dist/` страницу, где
магазин работает без сервера и Telegram, а рядом пронумерованы все экраны. Список экранов лежит в `preview/screens.json`.
Для снимков нужны Playwright с Chromium и ImageMagick.

Логотипы принадлежат их владельцам и взяты из наборов simple-icons (CC0) и LobeHub Icons (MIT), флаги из flag-icons (MIT),
шрифт Onest под лицензией OFL. Перед запуском проверьте правила использования брендов, которые будете продавать.

## Локальный запуск

Нужны [uv](https://docs.astral.sh/uv/) (сам поставит Python 3.12), Node.js 22+ и, по желанию, Docker.

**1. Создайте бота.** В [@BotFather](https://t.me/BotFather): `/newbot`, скопируйте токен. Свой Telegram ID узнайте у @userinfobot.

**2. Настройте окружение.**

```bash
cd tma-shop
cp .env.example .env      # впишите BOT_TOKEN и ADMIN_IDS
```

**3. Запустите базы.**

```bash
docker compose up -d postgres redis
```

Без Docker: удалите из `.env` строки `DATABASE_URL` и `REDIS_URL`. Магазин возьмёт SQLite и кэш в памяти.

**4. Запустите backend и бота** (один процесс, `http://localhost:8000`).

```bash
cd backend
uv sync
uv run alembic upgrade head
uv run uvicorn app.main:create_app --factory --reload
```

При первом старте каталог заполнится товарами из `MockProvider`.

**5. Запустите Mini App.** В обычном браузере нет `initData`, поэтому сгенерируйте его: он подписан вашим токеном, и
сервер проверяет подпись как обычно. Обхода авторизации в коде нет.

```bash
cd frontend
npm install
echo "VITE_DEV_INIT_DATA=$(cd ../backend && uv run python -m app.tools.dev_init_data --user-id ВАШ_ID)" > .env.local
npm run dev               # http://localhost:5173
```

Данные живут 24 часа, потом сгенерируйте их заново. Окно оплаты Stars в браузере не откроется, для него нужен шаг 6.

**6. Откройте внутри Telegram.** Mini App требует HTTPS, проще всего взять туннель:

```bash
cloudflared tunnel --url http://localhost:5173
```

Впишите выданный адрес в `WEBAPP_URL`, перезапустите backend и отправьте боту `/start`. Backend отдельно открывать не
нужно: dev-сервер проксирует `/api`. Stars списываются настоящие, но возвращаются кнопкой «Вернуть деньги» в админке.

### Тесты

```bash
cd backend
uv run pytest -n auto                    # SQLite
uv run ruff check . && uv run mypy

# на PostgreSQL и Redis. Базу и Redis тесты ОЧИЩАЮТ, поэтому берите отдельные
docker compose exec postgres createdb -U shop shop_test
TEST_DATABASE_URL=postgresql+asyncpg://shop:shop@localhost:5432/shop_test \
TEST_REDIS_URL=redis://localhost:6379/9 uv run pytest
```

## Деплой на VPS

Подойдёт Ubuntu 24.04, 1–2 ГБ памяти. Нужен домен, чья A-запись указывает на сервер. Ниже `shop.example.com`, замените на свой.

**1. Поставьте Docker, Nginx и Certbot.**

```bash
curl -fsSL https://get.docker.com | sh
sudo apt install -y nginx certbot python3-certbot-nginx
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable
```

**2. Скачайте код и заполните `.env`.**

```bash
git clone <адрес репозитория> && cd <репозиторий>/tma-shop
cp .env.example .env && chmod 600 .env
```

```ini
BOT_TOKEN=...
ADMIN_IDS=...
BOT_MODE=webhook
TELEGRAM_WEBHOOK_SECRET=...      # openssl rand -hex 32
PUBLIC_URL=https://shop.example.com
WEBAPP_URL=https://shop.example.com
POSTGRES_PASSWORD=...            # openssl rand -hex 24, задайте до первого запуска
SUPPORT_CONTACT=@...
TERMS_URL=https://...
```

**3. Настройте Nginx и SSL.** Сертификат нужен до запуска бота: Telegram примет вебхук только по HTTPS.

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/tma-shop
sudo sed -i 's/shop.example.com/ВАШ_ДОМЕН/' /etc/nginx/sites-available/tma-shop
sudo ln -s /etc/nginx/sites-available/tma-shop /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d ВАШ_ДОМЕН
```

Certbot сам включит редирект на HTTPS и продление сертификата.

**4. Запустите магазин.** Миграции применятся сами.

```bash
docker compose up -d --build
docker compose ps                              # все сервисы healthy
curl https://ВАШ_ДОМЕН/health                  # {"status":"ok"}
```

**5. Подключите Mini App в @BotFather.** `/mybots` → ваш бот → Bot Settings → Configure Mini App → Enable, адрес
`https://ВАШ_ДОМЕН`. Без этого реферальные ссылки `t.me/бот?startapp=...` не откроют магазин. Кнопку меню бот поставит сам.

**6. Crypto Pay** (прочитайте [правила](#правила-telegram)). В @CryptoBot: Crypto Pay → Create App, токен впишите в
`CRYPTO_PAY_TOKEN`. В настройках приложения включите вебхук `https://ВАШ_ДОМЕН/webhooks/crypto-pay`. Без вебхука тоже
работает: воркер проверяет счета раз в 30 секунд.

**Обновление и копии:**

```bash
git pull && docker compose up -d --build
docker compose logs -f backend
docker compose exec -T postgres pg_dump -U shop shop | gzip > backup-$(date +%F).sql.gz   # добавьте в cron
```

В базе лежат выданные коды и логины клиентов. Храните копии зашифрованными.

## Админ-панель

Доступна тем, чей ID указан в `ADMIN_IDS`.

**В боте.** `/admin` показывает выручку за день и месяц по способам оплаты и очередь ручных заказов. О каждом оплаченном заказе
приходит сообщение, у ручных есть кнопки «Взять в работу», «Выполнить и отправить данные клиенту», «Вернуть деньги». Данные
для клиента отправьте ответом: текстом, фото или файлом.

| Команда | Что делает |
|---|---|
| `/order 15` | карточка заказа |
| `/markup 25` | наценка на весь каталог |
| `/sync` | загрузить каталог и цены поставщиков |
| `/cancel` | отменить ввод данных |

**В Mini App.** Профиль → Админ-панель: очередь, выручка, каталог. Там же можно создать товар, менять закупочную цену,
скрывать позиции и загружать ключи. API: `/api/admin/*`, описание на `/docs` при `ENABLE_DOCS=true`.

**Возвраты.** Stars возвращаются через Telegram. Crypto Pay не умеет отменять оплаченный счёт, поэтому такие деньги приходят на
внутренний баланс клиента.

## Как подключить реального поставщика

1. Создайте `backend/app/fulfillment/airalo.py` с тремя методами:

```python
class AiraloProvider(FulfillmentProvider):
    code = "airalo"

    async def get_catalog(self, section: str) -> list[CatalogItem]:
        """Пакеты поставщика: sku, название, закупочная цена в USD."""

    async def create_order(self, request: ProviderOrderRequest) -> ProviderResult:
        """Купить. COMPLETED + Delivery(qr="LPA:1$...") или PENDING + provider_order_id."""

    async def check_order_status(self, provider_order_id: str) -> ProviderResult:
        """Вызывается каждые 5 секунд, пока заказ в PENDING."""
```

2. Добавьте экземпляр в список в `backend/app/fulfillment/registry.py`.
3. Укажите `PROVIDER_ESIM=airalo` в `.env`, перезапустите backend, отправьте боту `/sync`.

Товары прежнего поставщика снимутся с продажи, начатые заказы доведёт он сам. Больше ничего менять не нужно.

Что вернуть из методов:

| Результат | Что произойдёт |
|---|---|
| `COMPLETED` | клиент получит товар в приложении и в чате |
| `PENDING` | частичный результат (например, номер) виден сразу, опрос продолжится |
| `EXPIRED` | услуга не оказана (SMS не пришло): деньги автоматически вернутся на баланс |
| `FAILED` или исключение в `create_order` | заказ уйдёт админам, деньги не потеряются |

**Для OTP нужен другой поставщик.** SMS-Activate, указанный в исходном ТЗ, закрылся в конце 2025 года. Ищите замену среди
действующих сервисов (HeroSMS, 5sim, SMS-Man) и проверьте её на малой сумме.

**Склад ключей** (`stock`) уже работает: создайте товар в админке, выберите выдачу «Автоматически», загрузите ключи.

## Как добавить способ оплаты

Унаследуйте `PaymentGateway` и добавьте экземпляр в `payments/registry.py`. Обязательны `status` и `create_payment`, по желанию
`check_payment`, `cancel_payment` и `refund`. Из вебхука вызовите `ctx.orders.confirm_payment(code, confirmation)`:
выдача, рефералы и защита от дублей сработают сами. Образец: `payments/crypto_pay.py`.

**СБП.** `ENABLE_SBP=true` включает кнопку, но платить ей нельзя, пока не реализован `SbpGateway.create_payment` для вашего
эквайера: клиент увидит сообщение, что способ ещё не подключён. То же с `ENABLE_TON_CONNECT`.

## Как устроена надёжность

- **Авторизация.** Каждый запрос к `/api` несёт `initData`. Сервер проверяет подпись и возраст (24 часа).
- **Двойные вебхуки.** Redis-блокировка отсекает параллельные дубли, а гарантию даёт база: каждый переход статуса — условный
  `UPDATE`, каждое начисление на баланс имеет уникальный ключ. Даже при сбое Redis товар не выдаётся дважды.
- **Две оплаты одного заказа.** Вторая сумма зачисляется на баланс клиента, админы получают уведомление.
- **Оплата после истечения счёта.** Деньги принимаются, заказ выполняется.
- **Сбой посреди выдачи.** Воркер находит зависшие заказы. Если неизвестно, купил ли поставщик товар, повторной покупки не
  будет: заказ уйдёт админам.
- **Баланс.** Проверка и списание — один запрос к базе, поэтому параллельные оплаты не уводят его в минус. Минус возможен
  только при возврате покупки друга, если реферальный бонус уже потрачен.
- **Курсы.** Crypto Pay → CoinGecko → последний удачный курс → `.env`. Счета Crypto Pay выставляются в базовой валюте,
  пересчёт делает сам Crypto Pay, поэтому устаревший курс не приводит к недоплате.
- **Реферальный бонус** начисляется после выполнения заказа, а не после оплаты, и отзывается при возврате.

Запускайте один экземпляр backend. Воркер и вебхуки рассчитаны на несколько, но режим `polling` допускает только один.

## Что осталось сделать до продаж

- Подключить реальных поставщиков: `MockProvider` выдаёт ненастоящие коды с пометкой `MOCK`.
- Проверить закупочные цены: в демо-каталоге они примерные.
- Уточнить `STAR_USD_RATE` по фактическим выплатам Telegram и убедиться, что наценка покрывает комиссию.
- Опубликовать условия использования и политику возвратов.
- Настроить резервные копии базы и мониторинг `/health`.
