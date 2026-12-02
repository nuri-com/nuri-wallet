// Turns an .svg file into a JS module whose default export is a React component that
// draws the file through react-native-svg's SvgXml (native and web). Replaces
// react-native-svg-transformer and its ~325 build packages (#2015). Pure: no Metro, no fs.
//
// SvgXml applies presentation attributes only, it ignores <style> blocks and class
// selectors, so a file using them would silently render unstyled. Refuse those at build
// time instead: inline the fills as attributes in the asset.

// XML also allows "." in names, but SvgXml's parser (validNameCharacters = [a-zA-Z0-9:_-])
// stops at it, throws while parsing the tag and renders null, so a name with "." is
// refused here as an invalid tag or bad attribute.
const NAME = "[A-Za-z_:][-A-Za-z0-9_:]*";
const ATTR = new RegExp(`^\\s+(${NAME})\\s*=\\s*("[^"<]*"|'[^'<]*')`);
const OPEN = new RegExp(`^<(${NAME})`);
const CLOSE = new RegExp(`^</(${NAME})\\s*>`);

// SvgXml renders an element only if its literal tag is in react-native-svg's component
// registry (src/xmlTags.ts, 15.x); any other tag becomes a component that renders null,
// so unsupported artwork (<a>, <switch>, <animate> ...) would vanish without an error.
// The old SVGO pipeline also stripped editor metadata. Keep this list equal to xmlTags.
const SVGXML_TAGS = new Set([
  "circle",
  "clipPath",
  "defs",
  "ellipse",
  "filter",
  "feBlend",
  "feColorMatrix",
  "feComponentTransfer",
  "feComposite",
  "feConvolveMatrix",
  "feDiffuseLighting",
  "feDisplacementMap",
  "feDistantLight",
  "feDropShadow",
  "feFlood",
  "feGaussianBlur",
  "feImage",
  "feMerge",
  "feMergeNode",
  "feMorphology",
  "feOffset",
  "fePointLight",
  "feSpecularLighting",
  "feSpotLight",
  "feTile",
  "feTurbulence",
  "foreignObject",
  "g",
  "image",
  "line",
  "linearGradient",
  "marker",
  "mask",
  "path",
  "pattern",
  "polygon",
  "polyline",
  "radialGradient",
  "rect",
  "stop",
  "svg",
  "symbol",
  "text",
  "textPath",
  "tspan",
  "use",
]);
// Elements that draw nothing by definition. SvgXml renders them (and everything inside,
// e.g. Inkscape's <metadata><rdf:RDF>) as null, which is the intended result, so their
// subtrees are not checked.
const NON_RENDERING = new Set(["title", "desc", "metadata"]);
// Elements whose character data renders; CDATA is only accepted directly inside these.
const TEXT_ELEMENTS = new Set(["text", "tspan", "textPath", "title", "desc"]);

// The old transformer parsed every file at build time; SvgXml parses only at render and
// returns null on a parse error (missing image, no crash, no build failure). Check that
// the document is well-formed XML with one <svg> root so a broken asset fails the build.
// Returns the element and attribute names it read from real tags, so later checks never
// match text inside comments, CDATA or processing instructions, and where the root
// element starts and ends.
/** @param {string} src @param {string} name @returns {{ elements: Set<string>, attributes: Set<string>, rootStart: number, rootEnd: number, comments: Array<[number, number]> }} */
function assertWellFormed(src, name) {
  /** @type {Set<string>} */
  const elements = new Set();
  /** @type {Set<string>} */
  const attributes = new Set();
  const fail = (/** @type {string} */ why, /** @type {number} */ at) => {
    throw new Error(`${name}: malformed SVG, ${why} (at offset ${at})`);
  };
  // react-native-svg's SvgXml copies text and attribute values verbatim, it never decodes
  // entities (&amp; &#35; ...), so fill="&#35;f00" would reach the renderer as that literal
  // string. Decoding here is not safe either (&quot; or &lt; would break its parser), so
  // refuse: write the character itself, or use CDATA for text.
  const entity = (/** @type {number} */ at) => {
    throw new Error(
      `${name}: XML entity references are not supported by SvgXml; write the character itself (at offset ${at})`,
    );
  };
  /** @type {string[]} */
  const stack = [];
  /** @type {Array<[number, number]>} comment spans inside the root, [start, end) */
  const comments = [];
  let roots = 0;
  let rootName = "";
  let rootStart = 0;
  let rootEnd = src.length;
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt === -1) {
      if (stack.length === 0 && src.slice(i).trim() !== "") fail("text after the root", i);
      break;
    }
    if (stack.length === 0 && src.slice(i, lt).trim() !== "") fail("text outside the root", i);
    if (src.slice(i, lt).includes("&")) entity(i + src.slice(i, lt).indexOf("&"));
    const rest = src.slice(lt);
    let end;
    if (rest.startsWith("<!--")) {
      end = src.indexOf("-->", lt + 4);
      if (end === -1) fail("unclosed comment", lt);
      if (stack.length > 0) comments.push([lt, end + 3]);
      i = end + 3;
      continue;
    }
    if (rest.startsWith("<![CDATA[")) {
      if (stack.length === 0) fail("CDATA outside the root", lt);
      // SvgXml keeps CDATA as a text child of the current element. Only text elements
      // render text; anywhere else (a raw string under <svg> or <g>) native would get a
      // stray text node, so refuse it there.
      if (!TEXT_ELEMENTS.has(stack[stack.length - 1])) fail("CDATA outside a text element", lt);
      end = src.indexOf("]]>", lt + 9);
      if (end === -1) fail("unclosed CDATA", lt);
      i = end + 3;
      continue;
    }
    if (rest.startsWith("<?")) {
      // The XML declaration (and any PI target named xml, reserved) is only valid as
      // the very first bytes of the document; anywhere else it is malformed.
      if (/^<\?xml(?=[\s?])/i.test(rest) && lt !== 0) fail("XML declaration not at the start", lt);
      // SvgXml only skips "<?" itself and reads the rest of a PI as text, so inside the
      // root "<?editor x?>" would become a stray "editor x?>" child. Only prolog PIs
      // (before the root, which SvgXml skips as metadata) are safe.
      if (stack.length > 0 || roots > 0) fail("processing instruction after the prolog", lt);
      end = src.indexOf("?>", lt + 2);
      if (end === -1) fail("unclosed processing instruction", lt);
      i = end + 2;
      continue;
    }
    if (rest.startsWith("<!DOCTYPE") || rest.startsWith("<!doctype")) {
      if (roots > 0 || stack.length > 0) fail("DOCTYPE after the root", lt);
      end = src.indexOf(">", lt);
      if (end === -1 || src.slice(lt, end).includes("[")) fail("unsupported DOCTYPE", lt);
      i = end + 1;
      continue;
    }
    const close = CLOSE.exec(rest);
    if (close) {
      const open = stack.pop();
      if (open !== close[1]) fail(`</${close[1]}> does not close <${open ?? "nothing"}>`, lt);
      i = lt + close[0].length;
      if (stack.length === 0) rootEnd = i;
      continue;
    }
    const open = OPEN.exec(rest);
    if (!open) fail("invalid tag", lt);
    const tag = open[1];
    const localName = tag.replace(/^.*:/, "");
    const inNonRendering = stack.some((el) => NON_RENDERING.has(el));
    if (!inNonRendering) {
      // SvgXml looks elements up by their literal tag, its registry only has local names
      // (path, g, ...), so <svg:path> would render nothing. Prefixed attributes
      // (xlink:href, xml:space) are fine and stay allowed. A prefixed <style> falls
      // through to the clearer <style> refusal below.
      if (tag.includes(":") && localName.toLowerCase() !== "style") {
        throw new Error(
          `${name}: namespace-prefixed element <${tag}> is not supported by SvgXml; use the unprefixed name (at offset ${lt})`,
        );
      }
      elements.add(tag);
    }
    let j = lt + open[0].length;
    /** @type {Set<string>} */
    const seen = new Set();
    for (;;) {
      const attr = ATTR.exec(src.slice(j));
      if (!attr) break;
      if (seen.has(attr[1])) fail(`duplicate attribute ${attr[1]}`, j);
      if (attr[2].includes("&")) entity(j);
      // SvgXml's quoted-value reader treats "\" as an escape (it rewrites the value and,
      // per its intent, would skip a following quote), unlike XML where it is a plain
      // character. A value with a backslash never reaches the renderer as written, so
      // refuse it; no SVG presentation attribute needs one.
      if (attr[2].includes("\\")) {
        throw new Error(
          `${name}: backslash in attribute ${attr[1]} is not supported by SvgXml (at offset ${j})`,
        );
      }
      seen.add(attr[1]);
      // SvgXml drops <title>/<desc>/<metadata> with their whole subtree, so their
      // attributes (editor class= etc.) never render: only collect renderable ones.
      if (!inNonRendering && !NON_RENDERING.has(tag)) attributes.add(attr[1]);
      j += attr[0].length;
    }
    const tail = /^\s*(\/?)>/.exec(src.slice(j));
    if (!tail) fail(`bad attribute or unclosed <${open[1]}>`, j);
    // Checked once the tag parsed, so a malformed name still reports as malformed.
    if (
      !inNonRendering &&
      !tag.includes(":") &&
      localName.toLowerCase() !== "style" &&
      !SVGXML_TAGS.has(tag) &&
      !NON_RENDERING.has(tag)
    ) {
      throw new Error(
        `${name}: element <${tag}> is not rendered by SvgXml; remove it or convert it to supported shapes (at offset ${lt})`,
      );
    }
    if (stack.length === 0) {
      roots += 1;
      rootName = open[1];
      rootStart = lt;
      if (roots > 1) fail("more than one root element", lt);
    }
    if (!tail[1]) stack.push(open[1]);
    i = j + tail[0].length;
    if (stack.length === 0) rootEnd = i;
  }
  if (stack.length > 0) fail(`<${stack[stack.length - 1]}> is never closed`, src.length);
  if (roots === 0 || rootName !== "svg") fail("root element must be <svg>", 0);
  return { elements, attributes, rootStart, rootEnd, comments };
}

/** @param {string} src @param {string} filename @returns {string} the root <svg> element alone */
function assertSupportedSvg(src, filename) {
  const name = filename || "svg file";
  if (!/<svg[\s/>]/.test(src)) {
    throw new Error(`${name}: not an SVG document (no <svg> element)`);
  }
  const clean = src.replace(/^\uFEFF/, "");
  const { elements, attributes, rootStart, rootEnd, comments } = assertWellFormed(clean, name);
  // Only real tags count: <style> or class= inside a comment, CDATA or PI renders nothing.
  if ([...elements].some((el) => el.replace(/^.*:/, "").toLowerCase() === "style")) {
    throw new Error(`${name}: <style> is not supported by SvgXml; inline the styles as attributes`);
  }
  if (attributes.has("class")) {
    throw new Error(
      `${name}: class attributes are not supported by SvgXml; inline the styles as attributes`,
    );
  }
  // Drop comments inside the root too: they render nothing, and no later parser has to
  // agree with ours on where one ends.
  let out = "";
  let at = rootStart;
  for (const [start, end] of comments) {
    out += clean.slice(at, start);
    at = end;
  }
  return out + clean.slice(at, rootEnd);
}

/** @param {string} src @param {string} [filename] @returns {string} */
function svgToModule(src, filename) {
  // Emit only the root element. SvgXml's prolog scanner stops at the first "<", not at
  // "?>" or "-->", so a prolog PI, comment or DOCTYPE containing "<" would become the
  // parsed root instead of the <svg>. None of them render, so drop them.
  const xml = assertSupportedSvg(src, filename);
  return [
    'import * as React from "react";',
    'import { SvgXml } from "react-native-svg";',
    `const xml = ${JSON.stringify(xml)};`,
    "function SvgAsset(props) {",
    "  return React.createElement(SvgXml, { ...props, xml });",
    "}",
    "export default SvgAsset;",
    "",
  ].join("\n");
}

module.exports = { assertSupportedSvg, svgToModule };
