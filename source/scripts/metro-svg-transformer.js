// Metro babel transformer: .svg files become SvgXml components (scripts/svgModule.js),
// every other file goes to Expo's own babel transformer unchanged. Our replacement for
// react-native-svg-transformer (#2015).
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { svgToModule } = require("./svgModule");

const upstream = require(
  require.resolve("@expo/metro-config/babel-transformer", {
    paths: [path.dirname(require.resolve("expo/package.json"))],
  }),
);

function transform({ src, filename, ...rest }) {
  if (filename.endsWith(".svg")) {
    return upstream.transform({ src: svgToModule(src, filename), filename, ...rest });
  }
  return upstream.transform({ src, filename, ...rest });
}

// Part of Metro's cache key, so editing the SVG wrapping invalidates cached transforms.
function getCacheKey() {
  const hash = crypto.createHash("sha1");
  for (const file of [__filename, require.resolve("./svgModule")]) {
    hash.update(fs.readFileSync(file));
  }
  const upstreamKey = typeof upstream.getCacheKey === "function" ? upstream.getCacheKey() : "";
  return `${hash.digest("hex")}:${upstreamKey}`;
}

module.exports = { transform, getCacheKey };
