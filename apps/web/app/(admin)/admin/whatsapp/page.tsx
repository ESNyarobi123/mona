"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiPatch, apiPost } from "../../../../lib/admin-api";
import { AdminPageHeader } from "../../../../components/admin/AdminPageHeader";
import { AdminPanel } from "../../../../components/admin/dashboard/AdminPanel";
import { AdminKpiCard } from "../../../../components/admin/dashboard/AdminKpiCard";
import { AdminLoading } from "../../../../components/admin/dashboard/AdminLoading";
import { useAdminLocale } from "../../../../components/admin/AdminLocaleProvider";
import type { AdminMessageKey } from "../../../../lib/admin-i18n";

type SettingsPayload = {
  settings: {
    adminWhatsappNumber: string;
    botWhatsappNumber: string;
    lipaNamba: string;
    lipaNambaName: string;
    snippeApiKey: string;
    snippeWebhookSecret: string;
    paymentProvider: "SNIPPE" | "MANUAL";
    snippeWebhookUrl: string;
    botUrl: string;
    emergencyDeliveryFee: number;
  };
  bot: {
    online: boolean;
    status: {
      state: string;
      connected: boolean;
      needsQr: boolean;
      phone: string | null;
    } | null;
  };
  warnings?: {
    adminWhatsappMissing?: boolean;
    adminWhatsappSource?: "db" | "env" | "none";
  };
};

type Template = { id: string; label: string };

const STATE_KEYS: Record<string, AdminMessageKey> = {
  starting: "botStateStarting",
  qr: "botStateQr",
  connected: "botStateConnected",
  disconnected: "botStateDisconnected",
  logged_out: "botStateLoggedOut",
};

export default function AdminWhatsAppPage() {
  const { t } = useAdminLocale();
  const [payload, setPayload] = useState<SettingsPayload | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [form, setForm] = useState({
    adminWhatsappNumber: "",
    snippeApiKey: "",
    snippeWebhookSecret: "",
    emergencyDeliveryFee: "5000",
  });
  const [showApiKey, setShowApiKey] = useState(false);
  const [showWebhookSecret, setShowWebhookSecret] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [formDirty, setFormDirty] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [pairPhone, setPairPhone] = useState("");
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState("");

  const applyPayload = useCallback(async (data: SettingsPayload, syncForm: boolean) => {
    setPayload(data);
    if (syncForm) {
      setForm({
        adminWhatsappNumber: data.settings.adminWhatsappNumber,
        snippeApiKey: data.settings.snippeApiKey ?? "",
        snippeWebhookSecret: data.settings.snippeWebhookSecret ?? "",
        emergencyDeliveryFee: String(data.settings.emergencyDeliveryFee ?? 0),
      });
      setFormDirty(false);
    }
    // Prefill the pairing phone with the bot's number (user can override)
    setPairPhone((p) => p || data.settings.botWhatsappNumber || "");

    if (data.bot.status?.needsQr || data.bot.status?.state === "qr") {
      const qr = await apiGet<{ dataUrl: string | null }>("/api/admin/whatsapp/qr");
      setQrUrl(qr?.dataUrl ?? null);
    } else {
      setQrUrl(null);
    }
  }, []);

  const load = useCallback(
    async (syncForm = true) => {
      try {
        const data = await apiGet<SettingsPayload>("/api/admin/settings");
        await applyPayload(data, syncForm && !formDirty);
        setError("");
      } catch (e) {
        setError(e instanceof Error ? e.message : t("error"));
      } finally {
        setLoading(false);
      }
    },
    [applyPayload, formDirty, t]
  );

  const refreshBotStatus = useCallback(async () => {
    try {
      const data = await apiGet<SettingsPayload>("/api/admin/settings");
      await applyPayload(data, false);
    } catch {
      /* keep polling quiet — manual refresh shows errors */
    }
  }, [applyPayload]);

  useEffect(() => {
    void load(true);
    apiGet<Template[]>("/api/admin/notifications/test").then(setTemplates).catch(() => {});
    const timer = setInterval(() => {
      void refreshBotStatus();
    }, 8000);
    return () => clearInterval(timer);
  }, [load, refreshBotStatus]);

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiPatch("/api/admin/settings", {
        ...form,
        emergencyDeliveryFee: Number(form.emergencyDeliveryFee) || 0,
      });
      setFormDirty(false);
      await load(true);
      alert(t("settingsSaved"));
    } catch (err) {
      alert(err instanceof Error ? err.message : t("error"));
    } finally {
      setSaving(false);
    }
  }

  async function sendTest(templateId: string) {
    setTesting(templateId);
    try {
      await apiPost("/api/admin/notifications/test", { templateId });
      alert(t("testSent"));
    } catch (err) {
      alert(err instanceof Error ? err.message : t("error"));
    } finally {
      setTesting(null);
    }
  }

  async function getPairingCode() {
    setPairing(true);
    setPairError("");
    setPairCode(null);
    try {
      const res = await apiPost<{ code: string | null; message?: string }>(
        "/api/admin/whatsapp/pair",
        { phone: pairPhone.trim() },
      );
      if (res?.code) {
        setPairCode(res.code);
      } else {
        setPairError(res?.message ?? t("pairingCodeFailed"));
      }
    } catch (err) {
      setPairError(err instanceof Error ? err.message : t("pairingCodeFailed"));
    } finally {
      setPairing(false);
    }
  }

  const bot = payload?.bot;
  const status = bot?.status;
  const connected = !!status?.connected;
  const online = !!bot?.online;

  const stateLabel = useMemo(() => {
    if (!online) return t("botOffline");
    const key = STATE_KEYS[status?.state ?? ""];
    return key ? t(key) : status?.state ?? t("offline");
  }, [online, status?.state, t]);

  const statusTone = connected ? "success" : online ? "warning" : "danger";
  const statusIcon = connected ? "✅" : online ? "📱" : "⚠️";
  const linkedPhone = status?.phone ?? payload?.settings.botWhatsappNumber ?? null;

  if (loading && !payload) {
    return <AdminLoading label={t("loading")} />;
  }

  return (
    <div className="admin-dash">
      <AdminPageHeader
        title={t("whatsappPageTitle")}
        actions={
          <button
            type="button"
            className="admin-btn secondary sm"
            onClick={() => {
              setFormDirty(false);
              void load(true);
            }}
          >
            {t("refresh")}
          </button>
        }
      />

      {error && <p className="admin-error">{error}</p>}

      {payload?.warnings?.adminWhatsappMissing ? (
        <p className="admin-error" role="alert">
          {t("adminNumberMissing")}
        </p>
      ) : null}

      <div className="admin-kpi-grid">
        <AdminKpiCard
          label={t("botStatus")}
          value={connected ? t("online") : t("offline")}
          trend={stateLabel}
          tone={statusTone}
          trendUp={connected}
        />
        <AdminKpiCard
          label={t("linkedNumber")}
          value={linkedPhone ?? t("notLinked")}
          tone={linkedPhone ? "accent" : "default"}
        />
        <AdminKpiCard
          label={t("bridgeUrl")}
          value={online ? t("online") : t("offline")}
          trend={payload?.settings.botUrl ?? "—"}
          tone={online ? "success" : "warning"}
          trendUp={online}
        />
      </div>

      <div className="admin-dash-row admin-dash-row--equal">
        <AdminPanel title={t("botStatus")}>
          <div className="admin-wa-status">
            {!online ? (
              <div className="admin-wa-status__hero">
                <span className="admin-wa-status__dot admin-wa-status__dot--offline" aria-hidden>
                  ⚠️
                </span>
                <div className="admin-wa-status__text">
                  <strong>{t("botOffline")}</strong>
                  <small>
                    {t("botOfflineHint")}: <code>npm run dev:bot</code>
                  </small>
                </div>
              </div>
            ) : (
              <>
                <div className="admin-wa-status__hero">
                  <span
                    className={`admin-wa-status__dot admin-wa-status__dot--${connected ? "online" : "pending"}`}
                    aria-hidden
                  >
                    {statusIcon}
                  </span>
                  <div className="admin-wa-status__text">
                    <strong>{stateLabel}</strong>
                    <small>
                      {connected
                        ? t("botConnectedNoQr")
                        : qrUrl
                          ? t("botStateQr")
                          : t("waitingQr")}
                    </small>
                  </div>
                </div>

                <div className="admin-wa-meta">
                  <div className="admin-wa-meta__row">
                    <span>{t("linkedNumber")}</span>
                    <strong>{linkedPhone ?? t("notLinked")}</strong>
                  </div>
                  <div className="admin-wa-meta__row">
                    <span>{t("bridgeUrl")}</span>
                    <code>{payload?.settings.botUrl ?? "—"}</code>
                  </div>
                </div>
              </>
            )}
          </div>
        </AdminPanel>

        <AdminPanel title={t("qrCode")}>
          <div className="admin-wa-qr">
            {qrUrl ? (
              <>
                <div className="admin-wa-qr__frame">
                  <img src={qrUrl} alt={t("qrCode")} />
                </div>
                <p className="admin-wa-qr__hint">{t("qrScanHint")}</p>
              </>
            ) : connected ? (
              <div className="admin-wa-qr__empty">
                <span className="admin-wa-qr__empty-icon" aria-hidden>
                  ✅
                </span>
                <p>{t("botConnectedNoQr")}</p>
              </div>
            ) : (
              <div className="admin-wa-qr__empty">
                <span className="admin-wa-qr__empty-icon" aria-hidden>
                  📱
                </span>
                <p>{online ? t("waitingQr") : t("startBotFirst")}</p>
              </div>
            )}
          </div>
        </AdminPanel>
      </div>

      <AdminPanel title={t("pairingCodeTitle")}>
        <p className="admin-wa-panel-note">{t("pairingCodeIntro")}</p>
        <div className="admin-secret-row">
          <input
            className="admin-crud-form__input"
            value={pairPhone}
            onChange={(e) => setPairPhone(e.target.value)}
            placeholder="2557XXXXXXXX"
            inputMode="tel"
            aria-label={t("pairingCodePhoneLabel")}
          />
          <button
            type="button"
            className="admin-btn secondary sm"
            disabled={pairing || !pairPhone.trim()}
            onClick={() => void getPairingCode()}
          >
            {pairing ? t("sending") : t("pairingCodeGet")}
          </button>
        </div>
        {pairCode ? (
          <div className="admin-pair-code" data-testid="pairing-code">
            <span className="admin-pair-code__code">{pairCode}</span>
            <p className="admin-pair-code__hint">{t("pairingCodeHint")}</p>
          </div>
        ) : null}
        {pairError ? <p className="admin-error">{pairError}</p> : null}
      </AdminPanel>

      <AdminPanel title={t("settingsAdminLipa")}>
        <form className="admin-crud-form admin-crud-form--grid admin-wa-settings" onSubmit={saveSettings}>
          <div className="admin-crud-form__field admin-crud-form__field--full">
            <label className="admin-crud-form__label" htmlFor="wa-admin-number">
              {t("adminNumberLabel")}
            </label>
            <input
              id="wa-admin-number"
              className="admin-crud-form__input"
              value={form.adminWhatsappNumber}
              onChange={(e) => {
                setFormDirty(true);
                setForm({ ...form, adminWhatsappNumber: e.target.value });
              }}
              placeholder="2557XXXXXXXX"
            />
          </div>

          <div className="admin-crud-form__field admin-crud-form__field--full">
            <p className="admin-wa-panel-note admin-wa-panel-note--strong">
              {t("snippeSectionTitle")}
            </p>
            <p className="admin-wa-panel-note">
              {payload?.settings.paymentProvider === "SNIPPE"
                ? `✅ ${t("snippeActive")}`
                : `⚠️ ${t("snippeInactive")}`}
            </p>
          </div>

          <div className="admin-crud-form__field admin-crud-form__field--full">
            <label className="admin-crud-form__label" htmlFor="wa-snippe-key">
              {t("snippeApiKeyLabel")}
            </label>
            <div className="admin-secret-row">
              <input
                id="wa-snippe-key"
                className="admin-crud-form__input"
                type={showApiKey ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                value={form.snippeApiKey}
                onChange={(e) => {
                  setFormDirty(true);
                  setForm({ ...form, snippeApiKey: e.target.value });
                }}
                placeholder="snp_live_…"
              />
              <button
                type="button"
                className="admin-btn secondary sm"
                onClick={() => setShowApiKey((v) => !v)}
              >
                {showApiKey ? t("hideSecret") : t("showSecret")}
              </button>
            </div>
            <p className="admin-wa-panel-note">{t("snippeApiKeyHint")}</p>
          </div>

          <div className="admin-crud-form__field admin-crud-form__field--full">
            <label className="admin-crud-form__label" htmlFor="wa-snippe-secret">
              {t("snippeWebhookSecretLabel")}
            </label>
            <div className="admin-secret-row">
              <input
                id="wa-snippe-secret"
                className="admin-crud-form__input"
                type={showWebhookSecret ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                value={form.snippeWebhookSecret}
                onChange={(e) => {
                  setFormDirty(true);
                  setForm({ ...form, snippeWebhookSecret: e.target.value });
                }}
                placeholder="whsec_…"
              />
              <button
                type="button"
                className="admin-btn secondary sm"
                onClick={() => setShowWebhookSecret((v) => !v)}
              >
                {showWebhookSecret ? t("hideSecret") : t("showSecret")}
              </button>
            </div>
            <p className="admin-wa-panel-note">{t("snippeWebhookSecretHint")}</p>
          </div>

          <div className="admin-crud-form__field admin-crud-form__field--full">
            <label className="admin-crud-form__label" htmlFor="wa-snippe-webhook">
              {t("snippeWebhookUrlLabel")}
            </label>
            <div className="admin-secret-row">
              <input
                id="wa-snippe-webhook"
                className="admin-crud-form__input"
                readOnly
                value={payload?.settings.snippeWebhookUrl ?? ""}
              />
              <button
                type="button"
                className="admin-btn secondary sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(payload?.settings.snippeWebhookUrl ?? "");
                    setCopiedWebhook(true);
                    setTimeout(() => setCopiedWebhook(false), 2000);
                  } catch {
                    /* clipboard unavailable */
                  }
                }}
              >
                {copiedWebhook ? "✓" : t("copyValue")}
              </button>
            </div>
          </div>

          <div className="admin-crud-form__field admin-crud-form__field--full">
            <label className="admin-crud-form__label" htmlFor="wa-emergency-fee">
              {t("emergencyFeeLabel")} (TZS)
            </label>
            <input
              id="wa-emergency-fee"
              className="admin-crud-form__input"
              type="number"
              min={0}
              max={1000000}
              value={form.emergencyDeliveryFee}
              onChange={(e) => {
                setFormDirty(true);
                setForm({ ...form, emergencyDeliveryFee: e.target.value });
              }}
            />
            <p className="admin-wa-panel-note">{t("emergencyFeeHint")}</p>
          </div>

          <div className="admin-crud-form__actions admin-crud-form__field--full">
            <button type="submit" className="admin-btn" disabled={saving}>
              {saving ? t("saving") : t("saveSettings")}
            </button>
          </div>
        </form>
      </AdminPanel>

      <AdminPanel title={t("testNotifications")} badge={`${templates.length}`}>
        <p className="admin-wa-panel-note">{t("testNotificationsHint")}</p>
        {templates.length === 0 ? (
          <div className="admin-category-empty">
            <span aria-hidden>💬</span>
            <p>{t("testNotifications")}</p>
          </div>
        ) : (
          <div className="admin-wa-templates">
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="admin-wa-template"
                disabled={!!testing || !connected}
                onClick={() => sendTest(tpl.id)}
              >
                <span className="admin-wa-template__icon" aria-hidden>
                  💬
                </span>
                <span>{testing === tpl.id ? t("sending") : tpl.label}</span>
              </button>
            ))}
          </div>
        )}
      </AdminPanel>
    </div>
  );
}
