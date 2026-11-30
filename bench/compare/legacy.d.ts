declare module "node-pushnotifications" {
  interface LegacyResult {
    method: string
    message: Array<{ regId: unknown; error: unknown }>
  }

  export default class PushNotifications {
    constructor(settings: Record<string, unknown>)
    send(
      regIds: Array<{ id: string; type: string }>,
      data: Record<string, unknown>,
    ): Promise<LegacyResult[]>
  }
}
