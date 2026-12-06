export interface SimulatedDeliveryMessage {
  notificationId: string;
  channel: 'SMS' | 'EMAIL';
  recipientAddress: string;
  subject: string;
  body: string;
  correlationId: string;
  attempt: number;
}

export interface SimulatedDeliveryResult {
  provider: string;
  providerMessageId: string;
}

export interface DeliveryTransport {
  sendSms(msg: SimulatedDeliveryMessage): Promise<SimulatedDeliveryResult>;
  sendEmail(msg: SimulatedDeliveryMessage): Promise<SimulatedDeliveryResult>;
}

/**
 * Local deterministic notification transport simulator (no external paid providers).
 * Supports predictable failure triggers for local/E2E verification:
 * - Phone containing "FAIL_SMS" or ending in "0000" triggers simulated SMS gateway error.
 * - Email containing "fail-email@" triggers simulated SMTP bounce error.
 */
export const defaultSimulatedTransport: DeliveryTransport = {
  async sendSms(msg: SimulatedDeliveryMessage): Promise<SimulatedDeliveryResult> {
    const addr = msg.recipientAddress.trim();
    if (
      addr.toUpperCase().includes('FAIL_SMS') ||
      addr.endsWith('0000') ||
      addr === 'UNREACHABLE_SMS'
    ) {
      throw new Error(`Simulated SMS carrier timeout/unreachable for ${addr}`);
    }

    console.log(
      `[notification-sim:SMS] SENT to=${addr} id=${msg.notificationId} correlationId=${msg.correlationId} subject="${msg.subject}"`
    );
    return {
      provider: 'SIMULATED_SMS_GATEWAY',
      providerMessageId: `sms_${msg.notificationId}_a${msg.attempt}`,
    };
  },

  async sendEmail(msg: SimulatedDeliveryMessage): Promise<SimulatedDeliveryResult> {
    const addr = msg.recipientAddress.trim().toLowerCase();
    if (addr.includes('fail-email@') || addr.includes('deadletter@')) {
      throw new Error(`Simulated SMTP delivery failure for ${addr}`);
    }

    console.log(
      `[notification-sim:EMAIL] SENT to=${addr} id=${msg.notificationId} correlationId=${msg.correlationId} subject="${msg.subject}"`
    );
    return {
      provider: 'SIMULATED_EMAIL_SMTP',
      providerMessageId: `email_${msg.notificationId}_a${msg.attempt}`,
    };
  },
};
