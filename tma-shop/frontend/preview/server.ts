import type {
  AdminOrder,
  AdminProduct,
  Category,
  FulfillmentType,
  Me,
  OrderDetail,
  PaymentMethod,
  PayResult,
  ProductDetail,
  ProductSummary,
  Report,
  Variant,
} from '../src/lib/api';
import catalog from './catalog.json';

/**
 * The whole backend of the mock-up: it answers the same requests as the real one from memory.
 * `catalog.json` is what the real API returned for the demo catalogue.
 */

export type Scenario = 'history' | 'live' | 'empty';

interface DemoOrder extends OrderDetail {
  /** Seeded orders are shown or hidden by the chosen scenario; those made in the mock-up always stay. */
  seeded: boolean;
  taken: boolean;
}
type Delivery = NonNullable<OrderDetail['delivery']>;
type Product = ProductSummary & { keywords: string; detail: ProductDetail };

const { categories, methods } = catalog as unknown as { categories: Category[]; methods: PaymentMethod[] };
const products = catalog.products as unknown as Product[];
const admin = catalog.admin as unknown as Record<string, AdminProduct[]>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

let scenario: Scenario = 'history';
let markup = '20';
let nextId = 129;
const orders = new Map<number, DemoOrder>();
const me: Me = {
  id: 1,
  first_name: 'Анна',
  balance: '18.40',
  currency: 'USD',
  is_admin: true,
  referral_link: 'https://t.me/demo_shop_bot?startapp=ref_demo',
  referral_percent: '5',
  invited: 7,
  earned: '23.60',
  support_contact: '@demo_support',
};

const code = (seed: number, groups: number) =>
  Array.from({ length: groups }, (_, index) =>
    (((seed * 7919 + index * 104729 + 31) * 2654435761) >>> 0).toString(36).toUpperCase().padStart(4, '0').slice(-4),
  ).join('-');

function goods(order: DemoOrder): Delivery {
  if (order.category === 'esim') {
    const activation = `DEMO-${code(order.id, 3)}`;
    return {
      fields: [
        { label: 'Адрес SM-DP+', value: 'rsp.demo-esim.example' },
        { label: 'Код активации', value: activation },
      ],
      qr: `LPA:1$rsp.demo-esim.example$${activation}`,
      note:
        'Настройки → Сотовая связь → Добавить eSIM. Устанавливайте при стабильном Wi-Fi, ' +
        'пакет включится при первом подключении к сети в поездке.',
    };
  }
  if (order.product_slug === 'steam') {
    const note = `Кошелёк ${order.input_data.login ?? ''} пополнен. Баланс обновится в течение минуты.`;
    return { fields: [], qr: null, note };
  }
  if (order.category === 'giftcards')
    return { fields: [{ label: 'Код активации', value: `DEMO-${code(order.id, 3)}` }], qr: null, note: null };
  if (order.category === 'otp') {
    const sms = String(481920 + order.id * 7).padStart(6, '0');
    const fields = [...(order.delivery?.fields ?? phone(order.id)), { label: 'Код из SMS', value: sms }];
    return { fields, qr: null, note: `Текст сообщения: «Your verification code is ${sms}»` };
  }
  return {
    fields: [
      { label: 'Логин', value: `demo-${order.id}@example.com` },
      { label: 'Пароль', value: `DEMO-${code(order.id, 2)}` },
    ],
    qr: null,
    note: 'Смените пароль сразу после первого входа.',
  };
}

const phone = (id: number) => [{ label: 'Номер', value: `+44 7700 900${String(100 + (id % 900)).slice(-3)}` }];

function create(variantId: number, input: Record<string, string>, id = nextId++): DemoOrder {
  const product = products.find((item) => item.detail.variants.some((variant) => variant.id === variantId));
  const variant = product?.detail.variants.find((item) => item.id === variantId);
  if (!product || !variant) throw new Error(`No variant ${variantId}`);
  const order: DemoOrder = {
    id,
    status: 'pending_payment',
    product_title: product.title,
    variant_title: variant.title,
    product_slug: product.slug,
    category: product.category,
    icon: product.icon,
    color: product.color,
    fulfillment_type: variant.fulfillment_type,
    amount: variant.price.amount,
    currency: variant.price.currency,
    payment_method: null,
    created_at: ago(0),
    expires_at: ago(-30 * MINUTE),
    price: variant.price,
    input_data: input,
    refunded_to: null,
    delivery: null,
    seeded: false,
    taken: false,
  };
  orders.set(id, order);
  return order;
}

function seed(
  id: number,
  slug: string,
  title: string,
  age: number,
  patch: Partial<DemoOrder>,
  input: Record<string, string> = {},
): void {
  const variant = products
    .find((item) => item.slug === slug)
    ?.detail.variants.find((item) => item.title.includes(title));
  if (!variant) throw new Error(`No ${slug} ${title}`);
  const order = create(variant.id, input, id);
  Object.assign(order, { seeded: true, created_at: ago(age), expires_at: ago(age - 30 * MINUTE) }, patch);
  if (order.status === 'completed') order.delivery = goods(order);
}

seed(128, 'esim-jp', '20 ГБ', 4 * MINUTE, {});
seed(127, 'spotify', '12 месяцев', 9 * MINUTE, { status: 'processing' }, { account: 'anna@example.com' });
seed(126, 'otp-whatsapp', 'Великобритания', 11 * MINUTE, {
  status: 'processing',
  delivery: { fields: phone(126), qr: null, note: null },
});
seed(125, 'esim-tr', '10 ГБ', 2 * HOUR, { status: 'completed' });
seed(121, 'otp-telegram', 'Великобритания', 26 * HOUR, { status: 'completed' });
seed(118, 'apple', '$25', 74 * HOUR, { status: 'completed' });
seed(112, 'otp-discord', 'Германия', 150 * HOUR, { status: 'refunded', refunded_to: 'balance' });
seed(109, 'steam', '$20', 300 * HOUR, { status: 'completed' }, { login: 'anna_plays' });

const isLive = (order: DemoOrder) => ['pending_payment', 'paid', 'processing'].includes(order.status);
const visible = () =>
  [...orders.values()]
    .filter((order) => !order.seeded || scenario === 'live' || (scenario === 'history' && !isLive(order)))
    .sort((a, b) => b.id - a.id);

function paid(order: DemoOrder, method: string): void {
  if (order.status !== 'pending_payment') return;
  Object.assign(order, { status: 'processing', payment_method: method });
  if (order.fulfillment_type === 'manual') return; // finished in the admin panel of the mock-up
  const sms = order.category === 'otp';
  if (sms) order.delivery = { fields: phone(order.id), qr: null, note: null };
  window.setTimeout(
    () => {
      order.delivery = goods(order);
      order.status = 'completed';
    },
    sms ? 6000 : 1500,
  );
}

function orderOf(id: string | undefined): DemoOrder {
  const order = orders.get(Number(id));
  if (!order) throw new Failure('Заказ не найден', 404);
  return order;
}

class Failure extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const everyAdminProduct = () => Object.values(admin).flat();

function adminApi(method: string, path: string[], query: URLSearchParams, body: Record<string, unknown>): unknown {
  const [section, id, action] = path;
  if (section === 'stats') {
    const month = query.get('period') === 'month';
    const report: Report = {
      revenue: month ? '8421.60' : '412.35',
      profit: month ? '1403.60' : '68.72',
      orders: month ? 611 : 34,
      methods: [
        { gateway: 'stars', asset: 'XTR', count: month ? 402 : 23, amount: month ? '4980.10' : '241.15', asset_amount: month ? '383085' : '18550' },
        { gateway: 'crypto', asset: 'USDT', count: month ? 176 : 9, amount: month ? '3210.40' : '162.80', asset_amount: month ? '3210.40' : '162.80' },
        { gateway: 'balance', asset: 'USD', count: month ? 33 : 2, amount: month ? '231.10' : '8.40', asset_amount: month ? '231.10' : '8.40' },
      ],
    }; // prettier-ignore
    return report;
  }
  if (section === 'settings') {
    if (method === 'PUT') markup = String(body.markup_percent);
    return { markup_percent: markup };
  }
  if (section === 'orders' && !id)
    return [...orders.values()]
      .filter((order) => order.fulfillment_type === 'manual' && order.status === 'processing')
      .map((order): AdminOrder => ({ ...order, user_id: 1, needs_admin: true, admin_id: order.taken ? 1 : null, error: null })); // prettier-ignore
  if (section === 'orders') {
    const order = orderOf(id);
    if (action === 'take') order.taken = true;
    if (action === 'complete')
      Object.assign(order, { status: 'completed', delivery: { fields: [], qr: null, note: String(body.text) } });
    if (action === 'refund') Object.assign(order, { status: 'refunded', refunded_to: 'balance', delivery: null });
    return {};
  }
  if (section === 'products' && method === 'GET') return admin[query.get('category') ?? ''] ?? [];
  if (section === 'products' && !id) {
    const { title, slug, category } = body as Record<string, string>;
    const made = { id: Date.now(), category, slug, title, is_active: true, variants: [] } as unknown as AdminProduct;
    admin[made.category]?.push(made);
    return made;
  }
  if (section === 'products') {
    const product = everyAdminProduct().find((item) => item.id === Number(id));
    if (method === 'PATCH') Object.assign(product ?? {}, body);
    else
      product?.variants.push({
        id: Date.now(),
        provider: 'stock',
        title: String(body.title),
        subtitle: String(body.subtitle ?? ''),
        cost: String(body.cost),
        price: (Number(body.cost) * (1 + Number(markup) / 100)).toFixed(2),
        fulfillment_type: body.fulfillment_type as FulfillmentType,
        is_active: true,
        is_available: true,
        stock: body.fulfillment_type === 'auto' ? 0 : null,
      });
    return {};
  }
  if (section === 'variants') {
    const variant = everyAdminProduct()
      .flatMap((item) => item.variants)
      .find((item) => item.id === Number(id));
    if (action === 'stock' && variant)
      variant.stock = (variant.stock ?? 0) + (body.keys as string[]).filter((key) => key.trim()).length;
    else Object.assign(variant ?? {}, body);
    return {};
  }
  return {};
}

function answer(method: string, url: URL, body: Record<string, unknown>): unknown {
  const [root, id, action, ...rest] = url.pathname.replace(/^.*?\/api\//, '').split('/');
  const query = url.searchParams;
  if (root === 'me') return me;
  if (root === 'categories') return categories;
  if (root === 'payment-methods') return methods;
  if (root === 'products' && id) {
    const product = products.find((item) => item.slug === id);
    if (!product) throw new Failure('Товар не найден', 404);
    return product.detail;
  }
  if (root === 'products') {
    const words = (query.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const category = query.get('category');
    return products.filter(
      (item) =>
        (!category || item.category === category) &&
        words.every((word) => `${item.title} ${item.keywords}`.toLowerCase().includes(word)),
    );
  }
  if (root === 'admin') return adminApi(method, [id, action, ...rest].filter((part) => part !== undefined), query, body); // prettier-ignore
  if (root === 'orders' && !id && method === 'POST')
    return create(Number(body.variant_id), body.input as Record<string, string>);
  if (root === 'orders' && !id) {
    const before = Number(query.get('before') ?? Infinity);
    return visible()
      .filter((order) => order.id < before)
      .slice(0, Number(query.get('limit') ?? 20));
  }
  if (root === 'orders') {
    const order = orderOf(id);
    if (action === 'cancel') order.status = 'cancelled';
    if (action === 'check') {
      const wait = order.payment_method === 'crypto';
      order.payment_method = null;
      if (wait) paid(order, 'crypto');
    }
    if (action === 'pay') {
      const chosen = String(body.method);
      if (chosen === 'balance') {
        me.balance = (Number(me.balance) - Number(order.amount)).toFixed(2);
        paid(order, 'balance');
      } else order.payment_method = chosen;
      const link = chosen === 'stars' ? `https://t.me/$order-${order.id}` : 'https://t.me/CryptoBot?start=demo';
      const result: PayResult = {
        payment_id: `demo-${order.id}`,
        method: chosen,
        pay_url: chosen === 'balance' ? null : link,
        paid: chosen === 'balance',
      };
      return result;
    }
    return order;
  }
  throw new Failure('Не найдено', 404);
}

export function installServer(): void {
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'https://demo.invalid');
    if (!url.pathname.startsWith('/api/')) return real(input, init);
    await new Promise((resolve) => window.setTimeout(resolve, 90));
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    try {
      return Response.json(structuredClone(answer(init?.method ?? 'GET', url, body)) ?? null);
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      return Response.json({ detail: error.message }, { status: error.status });
    }
  };
}

export const setScenario = (next: Scenario): void => void (scenario = next);

export const payOrder = (id: number): void => paid(orderOf(String(id)), 'stars');

/** What Telegram's own payment sheet shows for an order. */
export function invoiceOf(id: number): { title: string; stars: number } {
  const order = orderOf(String(id));
  const variant: Pick<Variant, 'title'> = { title: order.variant_title };
  return { title: `${order.product_title}, ${variant.title}`, stars: order.price.stars };
}
