// UI strings, one file per language in lang/. Loads only the language Fontra
// is set to; Fontra reloads the page when that changes.
//
// Languages without a file here (currently Tagalog) show English.
// "{0}" in a string is replaced by the first argument of translate().

const importTimeStamp = Date.now(); // avoids caching
const strings = await loadStrings(currentLanguage());

function currentLanguage() {
  try {
    return globalThis.localStorage?.getItem("fontra-language-language") || "en";
  } catch (e) {
    // localStorage unavailable
    return "en";
  }
}

async function loadStrings(locale) {
  try {
    return (await import(`./lang/${locale}.js?t=${importTimeStamp}`)).strings;
  } catch (e) {
    // Fall back to English, then to the keys
    return locale === "en" ? {} : loadStrings("en");
  }
}

export function translate(key, ...args) {
  const text = strings[key] ?? key;
  return text.replace(/\{(\d+)\}/g, (match, index) =>
    index < args.length ? String(args[index]) : match
  );
}
