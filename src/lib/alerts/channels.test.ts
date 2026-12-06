import { afterEach, describe, expect, it, vi } from "vitest";

const postSlackWebhook = vi.fn();

vi.mock("@/lib/slack/notify", () => ({
  postSlackWebhook: (...a: unknown[]) => postSlackWebhook(...a)
}));

import { sendAlert, slackChannel, whatsappChannel } from "@/lib/alerts/channels";

describe("alert channels", () => {
  afterEach(() => {
    delete process.env.SLACK_AD_ALERTS_WEBHOOK_URL;
    delete process.env.AD_ALERTS_CHANNEL;
    postSlackWebhook.mockReset();
  });

  it("slackChannel posts to the ad-alerts webhook env var", async () => {
    process.env.SLACK_AD_ALERTS_WEBHOOK_URL = "https://example.invalid/hook";
    await slackChannel({ text: "hi", blocks: [{ type: "section" }] });
    expect(postSlackWebhook).toHaveBeenCalledWith(
      "https://example.invalid/hook",
      "hi",
      [{ type: "section" }]
    );
  });

  it("whatsappChannel throws not configured", async () => {
    await expect(whatsappChannel({ text: "hi" })).rejects.toThrow("not configured");
  });

  it("sendAlert throws when the webhook is missing", async () => {
    await expect(sendAlert({ text: "hi" })).rejects.toThrow("SLACK_AD_ALERTS_WEBHOOK_URL");
    expect(postSlackWebhook).not.toHaveBeenCalled();
  });
});
