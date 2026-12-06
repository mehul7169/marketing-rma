import { postSlackWebhook } from "@/lib/slack/notify";
import type { AlertMessage } from "@/lib/alerts/types";

export type { AlertMessage };

export function adAlertsWebhookUrl(): string | null {
  return process.env.SLACK_AD_ALERTS_WEBHOOK_URL?.trim() || null;
}

export function adAlertsChannelName(): "slack" | "whatsapp" {
  const raw = (process.env.AD_ALERTS_CHANNEL ?? "slack").trim().toLowerCase();
  return raw === "whatsapp" ? "whatsapp" : "slack";
}

export async function slackChannel(message: AlertMessage): Promise<void> {
  const url = adAlertsWebhookUrl();
  if (!url) throw new Error("SLACK_AD_ALERTS_WEBHOOK_URL is not set");
  await postSlackWebhook(url, message.text, message.blocks);
}

export async function whatsappChannel(_message: AlertMessage): Promise<void> {
  throw new Error("not configured");
}

/** Deliver an ad-alert message on the configured channel. Throws on failure. */
export async function sendAlert(message: AlertMessage): Promise<void> {
  const channel = adAlertsChannelName();
  if (channel === "whatsapp") {
    await whatsappChannel(message);
    return;
  }
  await slackChannel(message);
}
