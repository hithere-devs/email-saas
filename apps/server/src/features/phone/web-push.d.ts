declare module "web-push" {
  type Device = { endpoint: string; keys: { p256dh: string; auth: string } };
  type Options = {
    TTL?: number;
    urgency?: "very-low" | "low" | "normal" | "high";
    topic?: string;
    timeout?: number;
    vapidDetails?: { subject: string; publicKey: string; privateKey: string };
  };
  export class WebPushError extends Error {
    statusCode: number;
  }
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    device: Device,
    payload: string,
    options?: Options,
  ): Promise<{ statusCode: number }>;
}
