import { QRCodeSVG } from 'qrcode.react';

import type { OrderDetail } from '../lib/api';
import { openExternal } from '../lib/telegram';
import { CopyButton } from './ui';

const IS_IOS = /iPhone|iPad/.test(navigator.userAgent);
const isCode = (value: string) => /^\d{4,8}$/.test(value);
/** «481920» reads better as «481 920». */
const spaced = (code: string) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

/** The tear line of a paper ticket: two bites out of the sides and a row of dashes. */
function Tear() {
  return (
    <div aria-hidden className="relative h-6">
      <span className="absolute top-0 -left-3 size-6 rounded-full bg-page" />
      <span className="absolute top-0 -right-3 size-6 rounded-full bg-page" />
      <span className="absolute inset-x-5 top-1/2 border-t-2 border-dashed border-black/15" />
    </div>
  );
}

function WaitingForSms() {
  return (
    <div role="status" className="px-6 pt-2 pb-7 text-center">
      <div aria-hidden className="flex justify-center gap-2.5 py-4">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <span
            key={index}
            style={{ animationDelay: `${index * 0.13}s` }}
            className={`size-3.5 animate-dot rounded-full bg-paper-ink ${index === 3 ? 'ml-3' : ''}`}
          />
        ))}
      </div>
      <p className="text-[18px] font-semibold tracking-[-0.01em]">Ждём SMS</p>
      <p className="mx-auto max-w-[270px] pt-1 text-[15px] leading-snug text-balance text-paper-mute">
        Введите номер в сервисе и запросите код. Он появится здесь сам.
      </p>
    </div>
  );
}

/** What the customer paid for, on white paper: scanners need a light field, and nothing else here is this bright. */
export function Ticket({ order, delivery }: { order: OrderDetail; delivery: NonNullable<OrderDetail['delivery']> }) {
  const code = delivery.fields.find((field) => isCode(field.value));
  const fields = delivery.fields.filter((field) => field !== code);
  const waiting = order.status !== 'completed' && !code;
  const { qr, note } = delivery;
  const hasTop = qr !== null || code !== undefined;
  return (
    <section
      aria-label="Ваш товар"
      className="animate-rise overflow-hidden rounded-[28px] bg-paper text-paper-ink selection:bg-black selection:text-white"
    >
      {qr && (
        <div className="flex flex-col items-center px-6 pt-8 pb-5">
          <QRCodeSVG
            value={qr}
            size={236}
            level="M"
            bgColor="transparent"
            fgColor="#0c0c0d"
            title="QR-код eSIM"
            className="h-auto w-full max-w-[236px]"
          />
          <p className="pt-5 text-center text-[15px] leading-snug text-balance text-paper-mute">
            Отсканируйте камерой телефона, на который ставите eSIM
          </p>
          {IS_IOS && (
            <button
              type="button"
              onClick={() =>
                openExternal(`https://esimsetup.apple.com/esim_qrcode_provisioning?carddata=${encodeURIComponent(qr)}`)
              }
              className="press mt-4 min-h-[52px] w-full rounded-full bg-paper-ink px-5 text-[16px] font-semibold text-paper"
            >
              Установить на этот iPhone
            </button>
          )}
        </div>
      )}
      {code && (
        <div className="flex flex-col items-center px-6 pt-7 pb-5">
          <p className="text-[15px] text-paper-mute">{code.label}</p>
          <p className="animate-pop pt-1 pb-4 text-[62px] leading-none font-bold tracking-[-0.04em] select-all max-[359px]:text-[50px]">
            {spaced(code.value)}
          </p>
          <CopyButton onPaper label={code.label} value={code.value} />
        </div>
      )}
      {hasTop && fields.length > 0 && <Tear />}
      {fields.length > 0 && (
        <div className="px-6 py-3">
          {fields.map((field) => (
            <div key={field.label} className="flex items-center gap-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-[14px] text-paper-mute">{field.label}</p>
                <p
                  className={`pt-0.5 leading-tight font-semibold tracking-[-0.01em] break-all select-all ${field.value.length > 18 ? 'text-[16px]' : 'text-[19px]'}`}
                >
                  {field.value}
                </p>
              </div>
              <CopyButton onPaper label={field.label} value={field.value} />
            </div>
          ))}
        </div>
      )}
      {waiting && order.category === 'otp' && (
        <>
          <Tear />
          <WaitingForSms />
        </>
      )}
      {note && (
        <>
          {(hasTop || fields.length > 0) && <Tear />}
          <p className="px-6 pt-3 pb-6 text-[16px] leading-relaxed whitespace-pre-line [overflow-wrap:anywhere] first:pt-6">
            {note}
          </p>
        </>
      )}
    </section>
  );
}
