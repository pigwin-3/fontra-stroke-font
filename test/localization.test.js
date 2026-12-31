import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";

import { CAPS, JOINS } from "../src/stroke-data.js";

const strings = {};
for (const file of readdirSync(new URL("../src/lang/", import.meta.url))) {
  strings[file.replace(/\.js$/, "")] = (await import(`../src/lang/${file}`)).strings;
}

// The language is read when the module loads, so load a new copy for each case
let copies = 0;
async function loadWith(storage) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
  try {
    return (await import(`../src/localization.js?copy=${copies++}`)).translate;
  } finally {
    if (original) {
      Object.defineProperty(globalThis, "localStorage", original);
    } else {
      delete globalThis.localStorage;
    }
  }
}

function storageWith(language) {
  return {
    getItem: (key) => (key === "fontra-language-language" ? language : null),
  };
}

// Language codes offered by Fontra (src-js/fontra-core/src/localization.js)
const FONTRA_LANGUAGES = [
  "en",
  "zh-CN",
  "zh-TW",
  "ja",
  "de",
  "nl",
  "fr",
  "it",
  "es-ES",
  "es-419",
  "pt-BR",
  "pt-PT",
  "nb",
  "tl",
  "ru",
];

test("every table uses one of Fontra's language codes", () => {
  for (const language of Object.keys(strings)) {
    assert.ok(FONTRA_LANGUAGES.includes(language), language);
  }
});

test("every table has exactly the English keys", () => {
  const keys = Object.keys(strings.en).sort();
  for (const [language, table] of Object.entries(strings)) {
    assert.deepEqual(Object.keys(table).sort(), keys, language);
  }
});

test("every cap and join has a label", () => {
  for (const cap of CAPS) {
    assert.ok(`cap.${cap}` in strings.en, cap);
  }
  for (const join of JOINS) {
    assert.ok(`join.${join}` in strings.en, join);
  }
});

test("placeholders are kept in every language", () => {
  for (const [language, table] of Object.entries(strings)) {
    for (const [key, text] of Object.entries(table)) {
      const expected = strings.en[key].match(/\{\d+\}/g) || [];
      assert.deepEqual(text.match(/\{\d+\}/g) || [], expected, `${language} ${key}`);
    }
  }
});

test("the language comes from Fontra's localStorage key", async () => {
  for (const language of Object.keys(strings)) {
    const translate = await loadWith(storageWith(language));
    assert.equal(translate("field.width"), strings[language]["field.width"], language);
  }
});

test("without a language setting the strings are English", async () => {
  const throwing = {
    getItem() {
      throw new Error("denied");
    },
  };
  for (const storage of [storageWith(null), undefined, throwing]) {
    const translate = await loadWith(storage);
    assert.equal(translate("panel.title"), "Stroke font");
  }
});

test("arguments fill the placeholders", async () => {
  const english = await loadWith(storageWith("en"));
  const japanese = await loadWith(storageWith("ja"));
  assert.equal(english("source.current", "Bold"), "Source: Bold");
  assert.equal(japanese("source.current", "Bold"), "ソース: Bold");
  assert.equal(english("source.current"), "Source: {0}");
});

test("unknown languages fall back to English, unknown keys to the key", async () => {
  for (const language of ["tl", "xx"]) {
    const translate = await loadWith(storageWith(language));
    assert.equal(translate("panel.title"), "Stroke font");
  }
  const japanese = await loadWith(storageWith("ja"));
  assert.equal(japanese("no.such.key"), "no.such.key");
});
