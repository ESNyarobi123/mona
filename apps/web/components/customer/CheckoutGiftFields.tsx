"use client";

import { useAppLocale } from "../providers/AppLocaleProvider";

type Props = {
  step?: string | number;
  name: string;
  phone: string;
  onNameChange: (value: string) => void;
  onPhoneChange: (value: string) => void;
};

/** Optional "Send as gift / Zawadi" section for checkout forms. */
export function CheckoutGiftFields({ step = 4, name, phone, onNameChange, onPhoneChange }: Props) {
  const { t } = useAppLocale();

  return (
    <section className="checkout-card" data-testid="checkout-gift-section">
      <header className="checkout-card__head">
        <span className="checkout-card__step">{step}</span>
        <div>
          <h2>{t("giftTitle")}</h2>
          <p>{t("giftSub")}</p>
        </div>
      </header>
      <div className="checkout-fields">
        <label className="checkout-field">
          <span className="checkout-field__label">
            {t("giftRecipientName")} <span className="checkout-field__optional">{t("optional")}</span>
          </span>
          <div className="checkout-field__wrap">
            <span className="checkout-field__icon" aria-hidden>
              🎁
            </span>
            <input
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder={t("giftRecipientNamePlaceholder")}
              maxLength={120}
              autoComplete="off"
              data-testid="gift-to-name"
            />
          </div>
        </label>

        <label className="checkout-field">
          <span className="checkout-field__label">
            {t("giftRecipientPhone")} <span className="checkout-field__optional">{t("optional")}</span>
          </span>
          <div className="checkout-field__wrap">
            <span className="checkout-field__icon" aria-hidden>
              📱
            </span>
            <input
              type="tel"
              value={phone}
              onChange={(e) => onPhoneChange(e.target.value)}
              placeholder={t("giftRecipientPhonePlaceholder")}
              maxLength={30}
              autoComplete="off"
              data-testid="gift-to-phone"
            />
          </div>
        </label>
      </div>
    </section>
  );
}
