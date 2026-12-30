'use client';
import {useCallback, useSyncExternalStore} from 'react';
import {getHostRuntime, getInterfaceLocale, subscribeInterfaceLocale} from './host-runtime';
import type {InterfaceLocale} from './locale';
import en from '../messages/en.json';
import ru from '../messages/ru.json';
import es from '../messages/es.json';
import de from '../messages/de.json';
import fr from '../messages/fr.json';

const catalogues: Record<InterfaceLocale, Record<string, string>> = {en, ru, es, de, fr};
const pluralHead = /\{([a-zA-Z][a-zA-Z0-9_]*),\s*plural,/g;
type Values = Record<string, string | number>;

/** "{name}" becomes its value, once: a value is never read as a message itself. A number is written in the language's digits. */
function substitute(locale: InterfaceLocale, text: string, values?: Values) {
  return text.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (token, name: string) => {
    const value = values?.[name];
    return value === undefined ? token : typeof value === "number" ? new Intl.NumberFormat(locale).format(value) : value;
  });
}

/** "{count, plural, one {# day} other {# days}}" as the branch that fits the number in a language, with
 *  "#" as the number in that language's digits; "=N" matches a number exactly. Other text is substituted as usual. */
function formatMessage(locale: InterfaceLocale, message: string, values?: Values) {
  let result = ""; let from = 0;
  for (const head of message.matchAll(pluralHead)) {
    if (head.index < from) continue;
    const branches: Record<string, string> = {};
    let at = head.index + head[0].length;
    for (let selector; (selector = /^\s*(=\d+|[a-z]+)\s*\{/.exec(message.slice(at)));) {
      let end = at + selector[0].length;
      for (let depth = 1; end < message.length && depth; end++) depth += message[end] === "{" ? 1 : message[end] === "}" ? -1 : 0;
      branches[selector[1]] = message.slice(at + selector[0].length, end - 1);
      at = end;
    }
    const close = /^\s*\}/.exec(message.slice(at));
    if (!close || branches.other === undefined) continue;
    const value = values?.[head[1]];
    const count = typeof value === "number" && Number.isFinite(value) ? value : undefined;
    const branch = count === undefined ? branches.other
      : branches[`=${count}`] ?? branches[new Intl.PluralRules(locale).select(count)] ?? branches.other;
    const shown = count === undefined ? String(value ?? `{${head[1]}}`) : new Intl.NumberFormat(locale).format(count);
    result += substitute(locale, message.slice(from, head.index), values) + branch.split("#").map(part => substitute(locale, part, values)).join(shown);
    from = at + close[0].length;
  }
  return result + substitute(locale, message.slice(from), values);
}

/** Inside YouEye the service is YouEye AI, as everywhere else in Settings; on its own it is Pointer. German joins the
 *  name to a word with a hyphen. */
function ownName(text: string) {
  return getHostRuntime() ? text.replace(/\bPointer-(?=\p{L})/gu, "YouEye-AI-").replace(/\bPointer\b/g, "YouEye AI") : text;
}

/** Plain-text messages: React escapes interpolated values. Never use as HTML.
 *  A count that chooses a plural form is passed as a number, not as formatted text. */
export function translatePointer(locale: InterfaceLocale, text: string, values?: Values) {
  const message = Object.hasOwn(catalogues[locale], text) ? catalogues[locale][text]
    : Object.hasOwn(catalogues.en, text) ? catalogues.en[text] : text;
  return formatMessage(locale, ownName(message), values);
}
export function usePointerTranslations() {
  const locale = useSyncExternalStore(subscribeInterfaceLocale, getInterfaceLocale, () => 'en' as const);
  return Object.assign(useCallback((text: string, values?: Values) => translatePointer(locale, text, values), [locale]), {locale});
}

/** Format only interface data with the resolved host locale. */
export function createPointerFormats(locale: InterfaceLocale) {
  const number = (value: number, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, options).format(value);
  return {
    metric: (value: number | null | undefined, suffix = "") => value == null
      ? translatePointer(locale, "Unknown")
      : `${number(value, {minimumFractionDigits: value >= 100 ? 0 : 1, maximumFractionDigits: value >= 100 ? 0 : 1})}${suffix}`,
    price: (value: number | null, digits?: number) => value == null ? translatePointer(locale, "Unknown")
      : number(value, {style: "currency", currency: "USD", minimumFractionDigits: digits ?? (value < 1 ? 3 : 2), maximumFractionDigits: digits ?? (value < 1 ? 3 : 2)}),
    /** Spent money: cents from a dollar up, and below it enough places to show two significant figures
     *  (a request that cost $0.00012 must not read $0.00). */
    cost: (value: number | null | undefined) => {
      if (value == null) return translatePointer(locale, "Unknown");
      const size = Math.abs(value);
      const digits = size >= 1 || size === 0 ? 2 : Math.min(6, Math.max(2, 1 - Math.floor(Math.log10(size))));
      return number(value, {style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits});
    },
    tokens: (value: number | null) => value == null ? translatePointer(locale, "Unknown") : number(value, {notation: "compact"}),
    number,
    date: (value: number | string | Date) => {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? translatePointer(locale, "Not reported") : new Intl.DateTimeFormat(locale, {dateStyle: "medium", timeStyle: "short"}).format(date);
    },
  };
}

export function usePointerFormats() {
  return createPointerFormats(usePointerTranslations().locale);
}
