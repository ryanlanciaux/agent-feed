import * as Path from "node:path"
import { NativeMetro } from "@effect/ui-native/node"
import ExpoMetro from "expo/metro-config"

const projectRoot = import.meta.dirname
const repoRoot = Path.resolve(projectRoot, "..")
const nativeOrigin = Path.join(projectRoot, "package.json")

const config = ExpoMetro.getDefaultConfig(projectRoot)
config.watchFolders = [repoRoot]
config.resolver = {
  ...config.resolver,
  nodeModulesPaths: [Path.join(projectRoot, "node_modules")],
  resolveRequest: (context, moduleName, platform) => {
    const isBare = !moduleName.startsWith(".") && !Path.isAbsolute(moduleName)
    const nextContext =
      isBare && !context.originModulePath.startsWith(projectRoot + Path.sep)
        ? { ...context, originModulePath: nativeOrigin }
        : context
    return nextContext.resolveRequest(nextContext, moduleName, platform)
  },
}

export default NativeMetro.withEffectUi(config, {
  prebundle: !process.env.EXPO_PUBLIC_FEED_URL,
})
