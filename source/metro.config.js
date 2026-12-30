const { getDefaultConfig } = require("expo/metro-config");
const path = require("node:path");

const config = getDefaultConfig(__dirname);
const punycodePath = require.resolve("punycode/punycode.js");
// react-native-webview ships only a "not supported" stub for web; on web,
// resolve it to our iframe-backed implementation instead.
const webViewWebShim = path.resolve(__dirname, "lib/web/WebViewWeb.tsx");
// react-native-keychain has no web build; direct callers would hit undefined
// methods. Alias to a localStorage-backed shim on web.
const keychainWebShim = path.resolve(__dirname, "lib/web/ReactNativeKeychainWeb.ts");
// Node's `ws` needs `stream`, which native bundles cannot resolve; native builds
// get React Native's global WebSocket under that name instead.
const wsNativeShim = path.resolve(__dirname, "lib/native/wsReactNative.ts");
// Trim two barrels that pull ~800 KB of dead source into every bundle:
// viem/chains (all ~300 chains, app uses 9) and viem's accounts wordlists
// (ten BIP-39 languages, app only reads English).
const viemChainsShim = path.resolve(__dirname, "lib/shims/viemChains.js");
const viemWordlistsShim = path.resolve(__dirname, "lib/shims/viemWordlists.js");

// Enable package exports so Metro can resolve @bufbuild/protobuf/wire.
config.resolver.unstable_enablePackageExports = true;

// Add .mjs and .cjs support for Noble modules
config.resolver.sourceExts = [...config.resolver.sourceExts, "mjs", "cjs"];

// Ensure proper module resolution
config.resolver.resolverMainFields = ["react-native", "browser", "module", "main"];

// Polyfill Node core module imports used by SDK dependencies.
config.resolver.extraNodeModules = {
  ...(config.resolver.extraNodeModules || {}),
  events: require.resolve("events/"),
  punycode: punycodePath,
};

// viem's `chains` barrel pulls in the Tempo chain definitions, which reach
// `ox/tempo`'s salt miner. Its Node branch imports `node:worker_threads` behind
// a variable specifier — Metro resolves that anyway and fails the whole export,
// even though the branch is unreachable off Node (`isNode` is false in the app,
// and nothing here talks to Tempo). Resolving it to nothing keeps the module
// graph buildable; the only code that would notice is the code we never run.
const NODE_ONLY_STUBS = new Set(["node:worker_threads"]);

// These packages' `exports` and `browser` maps send Metro to a subpath they
// do not export, so every start warned and fell back to the file anyway.
// Resolving them by file directly is that same fallback, without the noise.
const FILE_RESOLVED = /^(@noble\/hashes|multiformats|uint8arrays|viem\/_esm)(\/|$)/;

// The debug tree is dev-only UI (gated behind __DEV__ in
// lib/debug/debugComponents.ts), but Metro bundles require() targets anyway.
// `expo export` and EAS release builds run with NODE_ENV=production, so resolve
// anything under the debug dirs to an empty module there. Dev servers keep
// NODE_ENV=development and are unaffected. The requires sit behind a runtime
// guard, so the empty modules are never executed in release builds.
const PRODUCTION = process.env.NODE_ENV === "production";
const DEBUG_DIRS = ["screens/debug", "services/arkade/debug", "lib/debug"].map(
  (dir) => path.resolve(__dirname, dir) + path.sep,
);

const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (PRODUCTION && moduleName.startsWith(".") && context.originModulePath) {
    const target = path.resolve(path.dirname(context.originModulePath), moduleName);
    if (DEBUG_DIRS.some((dir) => target.startsWith(dir))) {
      return { type: "empty" };
    }
  }

  if (FILE_RESOLVED.test(moduleName)) {
    return context.resolveRequest(
      { ...context, unstable_enablePackageExports: false },
      moduleName,
      platform,
    );
  }

  if (NODE_ONLY_STUBS.has(moduleName)) {
    return { type: "empty" };
  }

  if (platform === "web" && moduleName === "react-native-webview") {
    return {
      type: "sourceFile",
      filePath: webViewWebShim,
    };
  }

  if (platform === "web" && moduleName === "react-native-keychain") {
    return {
      type: "sourceFile",
      filePath: keychainWebShim,
    };
  }

  if (platform !== "web" && moduleName === "ws") {
    return {
      type: "sourceFile",
      filePath: wsNativeShim,
    };
  }

  if (moduleName === "viem/chains") {
    return { type: "sourceFile", filePath: viemChainsShim };
  }

  // Only viem's accounts barrel: other `./wordlists.js` importers keep theirs.
  if (
    moduleName === "./wordlists.js" &&
    context.originModulePath.endsWith("/viem/_esm/accounts/index.js")
  ) {
    return { type: "sourceFile", filePath: viemWordlistsShim };
  }

  if (moduleName === "punycode") {
    return {
      type: "sourceFile",
      filePath: punycodePath,
    };
  }

  return defaultResolveRequest
    ? defaultResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
};

// SVG: .svg files are React components drawn by react-native-svg's SvgXml, via our own
// small transformer (scripts/metro-svg-transformer.js) instead of react-native-svg-transformer.
config.resolver.assetExts = config.resolver.assetExts.filter((ext) => ext !== "svg");
config.resolver.sourceExts = [...config.resolver.sourceExts, "svg"];
config.transformer = {
  ...config.transformer,
  babelTransformerPath: require.resolve("./scripts/metro-svg-transformer.js"),
};

module.exports = config;
