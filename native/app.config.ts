import type { ConfigContext, ExpoConfig } from "expo/config"
import { isIPv4 } from "node:net"

export default ({ config }: ConfigContext): ExpoConfig => {
  const app = config as ExpoConfig
  const origin = process.env.EXPO_PUBLIC_FEED_URL
  if (!origin) return app
  const { protocol, hostname } = new URL(origin)
  if (protocol !== "http:" || !isIPv4(hostname)) return app
  const [first, second] = hostname.split(".").map(Number)
  if (first !== 100 || second < 64 || second > 127) return app
  const info = app.ios?.infoPlist ?? {}
  const transport = info.NSAppTransportSecurity ?? {}
  return {
    ...app,
    ios: {
      ...app.ios,
      infoPlist: {
        ...info,
        NSAppTransportSecurity: {
          ...transport,
          NSExceptionDomains: {
            ...transport.NSExceptionDomains,
            [hostname]: { NSExceptionAllowsInsecureHTTPLoads: true }
          }
        }
      }
    }
  }
}
