import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { transform } from "esbuild";
import React from "react";
import * as icons from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import * as apiModule from "../frontend/api.mjs";

const root = new URL("../", import.meta.url);

async function loadResultPreview() {
  const source = await fs.readFile(
    new URL("frontend/ResultPreview.jsx", root),
    "utf8",
  );
  const compiled = await transform(source, {
    loader: "jsx",
    format: "cjs",
    target: "es2022",
  });
  const modules = {
    react: React,
    "lucide-react": icons,
    "./api.mjs": apiModule,
  };
  const module = { exports: {} };
  const context = {
    require(name) {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    module,
    exports: module.exports,
    AbortController,
    fetch: async () => {
      throw Error("Unexpected fetch during initial render");
    },
    setTimeout,
    clearTimeout,
  };
  vm.createContext(context);
  vm.runInContext(compiled.code, context, {
    filename: "ResultPreview.jsx (test)",
  });
  return context.module.exports.default;
}

test("ResultPreview renders raster and SVG previews safely without hook or scope errors", async () => {
  const ResultPreview = await loadResultPreview();

  const pngMarkup = renderToStaticMarkup(
    React.createElement(ResultPreview, {
      image: { filename: "sample.png", type: "output", subfolder: "" },
      onClose() {},
      onAdopt() {},
      onConvertToSvg() {},
    }),
  );
  assert.match(pngMarkup, /画像を保存/);
  assert.match(pngMarkup, /SVGに変換/);
  assert.match(pngMarkup, /編集に使う/);
  assert.doesNotMatch(pngMarkup, /svg-preview-frame/);
  assert.doesNotMatch(pngMarkup, /次の画像/);

  const first = renderToStaticMarkup(
    React.createElement(ResultPreview, {
      image: { filename: "one.png" },
      index: 0,
      count: 3,
      onNavigate() {},
    }),
  );
  assert.match(first, /<button(?=[^>]*前の画像)[^>]*disabled/);
  assert.match(first, /<button(?=[^>]*次の画像)(?![^>]*disabled)/);
  assert.match(first, /1 \/ 3/);

  const svgMarkup = renderToStaticMarkup(
    React.createElement(ResultPreview, {
      image: {
        filename: "orime_unlimited_svg_00001_.svg",
        type: "output",
        subfolder: "svg",
      },
      onClose() {},
      onAdopt() {},
    }),
  );
  assert.match(svgMarkup, /svg-preview-frame bg-white/);
  assert.match(svgMarkup, /コード表示/);
  assert.match(svgMarkup, /SVGを保存/);
  assert.doesNotMatch(svgMarkup, /SVGに変換/);
});
